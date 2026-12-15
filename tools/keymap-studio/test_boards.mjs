// Use real ZMK geometry with synthetic bindings and fragmented Studio replies.
// No board whitelist or device-specific layout data is shipped to the editor.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { StudioClient } from "./client.js";
import { frame, Unframer } from "./framing.js";
import { readStudioKeymap } from "./keymap-read.js";
import { core, keymap } from "./messages.js";
import { forEachField, Writer } from "./proto.js";

const zmk = "../../vendor/zmk/app/";
const boards = [
  ["Corne", [[42, "dts/layouts/foostan/corne/6column"], [36, "dts/layouts/foostan/corne/5column"]]],
  ["Lily58", [[58, "dts/layouts/kata0510/lily58"]]],
  ["Sofle", [[60, "dts/layouts/josefadamcik/sofle"]]],
  ["Glove80", [[80, "boards/arm/glove80/glove80-layouts"]]],
  ["Eyelash Corne", [[48, "../../boards/shields/eyelash_corne/eyelash_corne-layouts"]]],
];

function readLayout([count, path]) {
  const file = new URL((path.startsWith(".") ? "" : zmk) + path + ".dtsi", import.meta.url);
  const source = readFileSync(file, "utf8");
  const name = source.match(/display-name\s*=\s*"([^"]+)"/)[1];
  const keys = Array.from(source.matchAll(/<&key_physical_attrs\s+([^>]+)>/g), match => {
    const values = match[1].match(/-?\d+/g).map(Number);
    assert.equal(values.length, 7);
    return values;
  });
  assert.equal(keys.length, count);
  return { name, keys };
}

function simulatedBoard(name, layouts) {
  let selected = 0;
  let saved = 0;
  let usages = layouts[0].keys.map((_, index) => 0x70004 + index % 26);
  let stored = usages.slice();
  function map() {
    const layer = new Writer().stringField(2, "Base");
    for (const usage of usages) {
      layer.messageField(3, new Writer().sint32Field(1, 1).uint32Field(2, usage));
    }
    return new Writer().messageField(1, layer);
  }
  return bytes => {
    let id, subsystem, method;
    new Unframer(packet => forEachField(packet, (field, wire, reader) => {
      if (field === 1) id = reader.uint32();
      else {
        subsystem = field;
        forEachField(reader.bytes(), (tag, wire, value) => {
          method = tag;
          if (field !== 5) return false;
          if (tag === 7) selected = value.uint32();
          else if (tag === 2) {
            let position = 0;
            forEachField(value.bytes(), (f, w, r) => {
              if (f === 2) position = r.uint32();
              else if (f === 3) {
                assert.ok(position < layouts[selected].keys.length);
                forEachField(r.bytes(), (param, wire, binding) => {
                  if (param !== 2) return false;
                  usages[position] = binding.uint32();
                  return true;
                });
              } else return false;
              return true;
            });
          } else return false;
          return true;
        });
      }
      return true;
    })).push(bytes);

    const payload = new Writer();
    switch (subsystem + "." + method) {
      case "3.1": payload.messageField(1, new Writer().stringField(1, name)); break;
      case "3.2": payload.uint32Field(2, 1); break;
      case "4.1": payload.messageField(1, new Writer().uint32Field(1, 1)); break;
      case "4.2": {
        const hid = new Writer().messageField(5, new Writer().uint32Field(1, 255));
        payload.messageField(2, new Writer().uint32Field(1, 1).stringField(2, "Key Press")
          .messageField(3, new Writer().messageField(1, hid)));
        break;
      }
      case "5.1": payload.messageField(1, map()); break;
      case "5.2": payload.tag(2, 0).varint(0); break;
      case "5.3": payload.boolField(3, selected !== saved || usages.some((v, i) => v !== stored[i])); break;
      case "5.4":
        saved = selected;
        stored = usages.slice();
        payload.messageField(4, new Writer().boolField(1, true));
        break;
      case "5.5":
        selected = saved;
        usages = stored.slice();
        payload.boolField(5, true);
        break;
      case "5.6": {
        const list = new Writer().uint32Field(1, selected);
        for (const layout of layouts) {
          const item = new Writer().stringField(1, layout.name);
          for (const values of layout.keys) {
            const key = new Writer();
            values.forEach((v, i) => key.sint32Field(i + 1, v));
            item.messageField(2, key);
          }
          list.messageField(2, item);
        }
        payload.messageField(6, list);
        break;
      }
      case "5.7": payload.messageField(7, new Writer().messageField(1, map())); break;
      default: throw new Error(`Unexpected request ${subsystem}.${method}`);
    }
    return frame(new Writer().messageField(1, new Writer().uint32Field(1, id).messageField(subsystem, payload)).finish());
  };
}

for (const [name, specs] of boards) {
  test(`${name} loads, edits, saves and restores its keymap over simulated USB`, async t => {
    const layouts = specs.map(readLayout);
    const reply = simulatedBoard(name, layouts);
    let input;
    const client = new StudioClient();
    await client.connect(undefined, {
      open: async () => {},
      close: async () => {},
      readable: new ReadableStream({ start(controller) { input = controller; } }),
      writable: new WritableStream({ write(bytes) {
        const response = reply(bytes);
        for (let i = 0; i < response.length; i += 20) input.enqueue(response.slice(i, i + 20));
      } }),
    });
    t.after(() => client.disconnect());
    const send = (system, request) => client.request(system, request);
    assert.equal((await send("core", core.getDeviceInfo())).info.name, name);
    assert.equal((await send("core", core.getLockState())).locked, false);
    const first = await readStudioKeymap(send, null, () => {});
    assert.equal(first.catalog.get(1).displayName, "Key Press");
    assert.equal(first.unsaved, false);
    assert.equal(first.layouts.layouts.length, layouts.length);
    for (const [index, layout] of layouts.entries()) {
      const { result } = await send("keymap", keymap.setActivePhysicalLayout(index));
      assert.ok(result.ok.layers[0].bindings.length >= layout.keys.length);
      const refresh = await readStudioKeymap(send, first.catalog, () => {});
      assert.equal(refresh.layouts.activeLayoutIndex, index);
      assert.equal(refresh.unsaved, index !== 0);
      const actual = refresh.layouts.layouts[index];
      assert.equal(actual.name, layout.name);
      assert.deepEqual(actual.keys.map(k => [k.width, k.height, k.x, k.y, k.r, k.rx, k.ry]), layout.keys);
    }
    assert.ok((await send("keymap", keymap.discardChanges())).ok);
    const restored = await readStudioKeymap(send, first.catalog, () => {});
    assert.equal(restored.layouts.activeLayoutIndex, 0);
    assert.equal(restored.unsaved, false);

    const position = layouts[0].keys.length - 1;
    const binding = { behaviorId: 1, param1: 0x70029, param2: 0 };
    const edit = await send("keymap", keymap.setLayerBinding(0, position, binding));
    assert.equal(edit.code, 0);
    assert.equal((await send("keymap", keymap.checkUnsavedChanges())).unsaved, true);
    assert.equal((await send("keymap", keymap.saveChanges())).result.ok, true);
    const saved = await readStudioKeymap(send, first.catalog, () => {});
    assert.deepEqual(saved.keymap.layers[0].bindings[position], binding);
    assert.equal(saved.unsaved, false);
  });
}
