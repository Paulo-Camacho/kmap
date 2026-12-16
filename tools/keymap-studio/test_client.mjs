import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { StudioClient } from "./client.js";
import { core, keymap } from "./messages.js";
import { frame, SOF, Unframer } from "./framing.js";
import { BatteryMonitor, deviceKey, selectBluetoothDevice } from "./battery.js";
import { readStudioKeymap, hasCompleteBindings } from "./keymap-read.js";
import { connectionView, describeStudioFailure } from "./connection-status.js";
import { brand, keyboardPreview, keycap, keycapArt, logoSvg } from "./wordmark.js";
import { TRAY_KEYS } from "./tray.js";

test("editor and picker preserve the preview geometry of wide, tall and standard keys", () => {
  const sizes = new Set(TRAY_KEYS.map(({ w }) => w * 100));
  for (const [width, height] of [...Array.from(sizes, width => [width, 100]), [100, 150]]) {
    const svg = keycapArt(width, height);
    assert.ok(svg.includes(`viewBox="0 0 ${width} ${height}"`));
    assert.ok(svg.includes(keycap({ width, height })));
    assert.match(svg, /aria-hidden="true"/);
  }
});

test("the README logo uses the four Kmap preview keycaps", () => {
  assert.equal(brand, "Kmap");
  const icon = readFileSync(new URL("../../icon.svg", import.meta.url), "utf8");
  assert.equal(icon, logoSvg());
  assert.equal(keyboardPreview().split(icon).length, 2, "the preview contains the complete logo once");
});

test("connection guide distinguishes a dropped link, a missing reply, and a failed keymap read", () => {
  assert.equal(describeStudioFailure(new Error("Studio notifications stopped."), "Bluetooth", "open").title,
    "Studio connection closed");
  assert.equal(describeStudioFailure(new Error("org.bluez.Error.Failed: Not connected"), "Bluetooth", "handshake").title,
    "Bluetooth link dropped");
  const timeout = new Error("request 148 to core timed out; reconnect and check the keymap");
  const handshake = describeStudioFailure(timeout, "Bluetooth", "handshake");
  assert.equal(handshake.step, "connect");
  assert.equal(handshake.title, "No Studio reply over Bluetooth");
  assert.doesNotMatch(handshake.help, /148|core/);
  const read = describeStudioFailure(timeout, "Bluetooth", "keymap");
  assert.equal(read.step, "keymap");
  assert.match(read.help, /Studio replied/);
});

test("a Bluetooth drop during unlock preserves the Linux reason", async () => {
  const client = new StudioClient();
  client.bluetooth = { disconnect: async () => {} };
  client.writer = { write: async () => {} };
  const pending = client.request("core", core.getLockState());
  await new Promise(resolve => setImmediate(resolve));
  const cause = new Error("The keyboard's Bluetooth connection closed. org.bluez.Reason.Timeout");
  await client.disconnect(cause);
  await assert.rejects(pending, error => error === cause);
  assert.equal(describeStudioFailure(cause, "Bluetooth", "handshake").title, "Bluetooth link dropped");
});

test("failed Bluetooth writes reject promptly and clear the pending response", async () => {
  const client = new StudioClient();
  client.writer = { write: async () => { throw new Error("Bluetooth link lost"); } };
  await assert.rejects(client.request("core", core.getDeviceInfo()), /Bluetooth link lost/);
  assert.equal(client.pending.size, 0);
});

test("reconnecting discards an interrupted frame", () => {
  const frames = [];
  const reader = new Unframer(bytes => frames.push([...bytes]));
  reader.push([0xab, 5, 0xac]);
  reader.reset();
  reader.push([0xab, 8, 0xad]);
  assert.deepEqual(frames, [[8]]);
});

test("a new start byte recovers the first reply after a truncated frame", () => {
  const replies = [];
  const reader = new Unframer(bytes => replies.push([...bytes]));
  reader.push([SOF, 5]);
  reader.push(frame([8]));
  assert.deepEqual(replies, [[8]]);
});

test("a write that never finishes times out and closes its session before any queued edit", async () => {
  const client = new StudioClient();
  let writes = 0;
  client.bluetooth = { disconnect: async () => {} };
  client.writer = { write: () => { writes++; return new Promise(() => {}); } };
  const first = assert.rejects(client.request("core", core.getDeviceInfo(), 20), /timed out; reconnect/);
  const queued = assert.rejects(client.request("keymap", keymap.saveChanges()), /original editor session/);
  await Promise.all([first, queued]);
  assert.equal(client.connected, false);
  assert.equal(client.pending.size, 0);
  assert.equal(writes, 1);
});

test("same-name Bluetooth boards resolve by active address, including when one goes offline", () => {
  const first = { name: "Board", address: "AA:11", connected: true, studioReady: false };
  const second = { name: "Board", address: "BB:22", connected: true, studioReady: true };
  const devices = [first, second];
  assert.equal(selectBluetoothDevice(devices, ""), second);
  first.studioReady = true;
  assert.equal(selectBluetoothDevice(devices, "", undefined, deviceKey(second)), second);
  assert.equal(selectBluetoothDevice(devices, deviceKey(first), second.address), second);
  second.connected = false;
  assert.equal(selectBluetoothDevice(devices, deviceKey(second)), second);
  assert.equal(selectBluetoothDevice([first], deviceKey(first), second.address), null);
});

test("refresh reuses a session catalog and reads fresh layout, keys and dirty state", async () => {
  const calls = [];
  const read = async (subsystem) => {
    calls.push(subsystem);
    if (subsystem === "behaviors") {
      return calls.filter((call) => call === "behaviors").length === 1
        ? { ids: Array.from({ length: 40 }, (_, index) => index + 1) }
        : { details: { displayName: "Example" } };
    }
    return { layouts: {}, keymap: { calls: calls.length }, unsaved: calls.length === 3 };
  };
  const first = await readStudioKeymap(read, null, () => {});
  assert.equal(first.catalog.size, 40);
  assert.equal(calls.length, 44);
  calls.length = 0;
  const refresh = await readStudioKeymap(read, first.catalog, () => {});
  assert.deepEqual(calls, ["keymap", "keymap", "keymap"]);
  assert.equal(refresh.catalog, first.catalog);
  assert.notEqual(refresh.keymap.calls, first.keymap.calls);
  assert.equal(refresh.unsaved, true);
});

test("disconnect releases the Bluetooth editor and rejects outstanding RPCs", async () => {
  const client = new StudioClient();
  let released = false;
  let rejection;
  client.bluetooth = { disconnect: async () => { released = true; } };
  client.transport = "bluetooth";
  client.writer = { write: async () => {} };
  const pending = client.request("core", core.getDeviceInfo()).catch(error => { rejection = error; });
  await new Promise(resolve => setImmediate(resolve));
  await client.disconnect();
  await pending;
  assert.equal(released, true);
  assert.equal(client.connected, false);
  assert.equal(client.transport, null);
  assert.match(rejection.message, /disconnected/);
});

test("queued requests cannot edit a newly connected session", async () => {
  const client = new StudioClient();
  let releaseQueue;
  client.queue = new Promise(resolve => { releaseQueue = resolve; });
  let writes = 0;
  client.writer = { write: async () => { writes++; } };
  const request = client.request("core", core.getDeviceInfo());
  client.connectionEpoch++;
  releaseQueue();
  await assert.rejects(request, /original editor session/);
  assert.equal(writes, 0);
});

test("battery polling keeps going after a render error", async () => {
  const realFetch = globalThis.fetch;
  const realError = console.error;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ state: "on", levels: { left: 50 } }) });
  console.error = () => {};
  const monitor = new BatteryMonitor(() => { throw new Error("render failed"); });
  try {
    await monitor.poll();
    assert.ok(monitor.timer, "next poll is scheduled");
  } finally {
    clearTimeout(monitor.timer);
    globalThis.fetch = realFetch;
    console.error = realError;
  }
});

test("battery monitor forwards multi-device metadata for single-battery keyboards", async () => {
  const realFetch = globalThis.fetch;
  let received = null;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      state: "on",
      name: "Photon",
      address: "C8:1B:8C:C0:D9:C6",
      split: false,
      studioBle: true,
      bluetoothEditor: true,
      levels: { battery: 55 },
      devices: [{ name: "Photon", address: "C8:1B:8C:C0:D9:C6", connected: true, split: false, studioBle: true, levels: { battery: 55 } }],
    }),
  });
  const monitor = new BatteryMonitor((report) => { received = report; });
  try {
    await monitor.poll();
    assert.equal(received.name, "Photon");
    assert.equal(received.split, false);
    assert.equal(received.studioBle, true);
    assert.equal(received.levels.get("battery"), 55);
    assert.equal(received.devices.length, 1);
  } finally {
    clearTimeout(monitor.timer);
    globalThis.fetch = realFetch;
  }
});

test("USB disconnect releases both stream locks so the port can reopen", async () => {
  const client = new StudioClient();
  const port = {
    readable: new ReadableStream(),
    writable: new WritableStream(),
    close: async () => {
      assert.equal(port.readable.locked, false);
      assert.equal(port.writable.locked, false);
    },
  };
  let closes = 0;
  const close = port.close;
  port.close = async () => { await close(); closes++; };
  for (let i = 0; i < 2; i++) {
    port.readable = new ReadableStream();
    client.port = port;
    client.writer = port.writable.getWriter();
    const reading = client.readLoop();
    await client.disconnect();
    await reading;
  }
  assert.equal(closes, 2);
});

test("a USB port can be chosen before replacing the current session", async () => {
  const client = new StudioClient();
  const events = [];
  const oldLink = { disconnect: async () => events.push("close Bluetooth") };
  client.bluetooth = oldLink;
  client.transport = "bluetooth";
  client.writer = { write: async () => {} };
  const port = {
    readable: new ReadableStream(),
    writable: new WritableStream(),
    open: async () => events.push("open USB"),
    close: async () => {},
  };
  let choices = 0;
  client.chooseSerialPort = async () => {
    choices++;
    assert.equal(client.bluetooth, oldLink);
    events.push("choose USB");
    return port;
  };

  const picked = await client.chooseSerialPort();
  assert.equal(client.connected, true);
  await client.disconnect();
  await client.connect(undefined, picked);
  assert.equal(client.transport, "usb");
  assert.equal(choices, 1);
  assert.deepEqual(events, ["choose USB", "close Bluetooth", "open USB"]);
  await client.disconnect();
});

test("a failed transport write closes the session before a queued save", async () => {
  const client = new StudioClient();
  let writes = 0;
  client.bluetooth = { disconnect: async () => {} };
  client.writer = { write() { writes++; throw new Error("link lost"); } };
  const edit = client.request("keymap", keymap.setLayerBinding(0, 0, { behaviorId: 1 }));
  const save = client.request("keymap", keymap.saveChanges());
  await Promise.all([
    assert.rejects(edit, /link lost/),
    assert.rejects(save, /original editor session/),
  ]);
  assert.equal(writes, 1);
  assert.equal(client.connected, false);
});

test("a USB port with no usable streams closes without emitting connected", async () => {
  const client = new StudioClient();
  let connected = false;
  let closed = false;
  client.addEventListener("connected", () => { connected = true; });
  const port = {
    open: async () => {},
    close: async () => { closed = true; },
    readable: null,
    writable: new WritableStream(),
  };
  await assert.rejects(client.connect(undefined, port), /USB/);
  assert.equal(connected, false);
  assert.equal(closed, true);
  assert.equal(client.port, null);
  assert.equal(port.writable.locked, false);
});

test("editing requires every physical key on every layer, but accepts spare positions", () => {
  const layout = { keys: Array(36) };
  const full = { bindings: Array(42) };
  assert.equal(hasCompleteBindings(layout, { layers: [full] }), true);
  assert.equal(hasCompleteBindings(layout, { layers: [full, { bindings: Array(35) }] }), false);
  assert.equal(hasCompleteBindings(null, { layers: [full] }), false);
  assert.equal(hasCompleteBindings(layout, { layers: [] }), false);
});

const guide = overrides => connectionView({
  bluetooth: { state: "on", editorAvailable: true },
  bluetoothReady: true,
  serialSupported: true,
  ...overrides,
});

test("discovery, opening a port and waiting for Studio have distinct instructions", () => {
  assert.equal(guide({}).step, "keyboard");
  assert.match(guide({ bluetoothReady: false, bluetooth: { state: "starting" } }).detail, /Checking/);
  assert.match(guide({ connecting: "usb" }).detail, /serial port/);
  for (const transport of ["USB", "Bluetooth"]) {
    const view = guide({ connecting: transport.toLowerCase(), transport });
    assert.equal(view.step, "studio");
    assert.match(view.detail, /reply/);
    assert.equal(view.badge, transport);
  }
});

test("the transport label stays consistent through unlock, reading and editing", () => {
  const detail = "Reading layers and keys…";
  for (const transport of ["USB", "Bluetooth"]) {
    const session = { transport, bluetooth: { state: "error", serverUnavailable: true } };
    const locked = guide({ ...session, locked: true, unlockHint: "Unlock on the keyboard." });
    const reading = guide({ ...session, connecting: "usb", loading: { detail } });
    const loaded = guide({ ...session, ready: true });
    assert.equal(locked.step, "studio");
    assert.equal(locked.detail, "Unlock on the keyboard.");
    assert.equal(reading.step, "keymap");
    assert.equal(reading.detail, detail);
    assert.equal(loaded.step, undefined);
    for (const view of [locked, reading, loaded]) assert.equal(view.badge, transport);
  }
});

test("only a live editor can retry a keymap read in place", () => {
  const failure = describeStudioFailure(new Error("read failed"), "Bluetooth", "keymap");
  const retry = guide({ transport: "Bluetooth", failure });
  assert.equal(retry.retry, true);
  assert.equal(retry.title, failure.title);
  assert.equal(retry.badge, "Bluetooth");
  const offline = guide({ failure, reconnecting: true });
  assert.equal(offline.badge, "Disconnected");
  assert.ok(!offline.retry);
  const gap = guide({ transport: "USB", gap: ["No layers found", "Check the firmware."] });
  assert.equal(gap.retry, true);
  assert.equal(gap.detail, "Check the firmware.");
  assert.equal(guide({ switching: true }).title, "Switching keyboards");
  assert.equal(guide({ reconnecting: true }).title, "Reconnect your keyboard");
});

test("the preview uses the reported layout before the actions and bindings arrive", async () => {
  const layouts = { activeLayoutIndex: 1, layouts: [{}, { keys: Array(36) }] };
  const stages = [];
  let preview;
  const read = async subsystem => {
    if (subsystem === "behaviors") assert.equal(preview, layouts.layouts[1]);
    return { layouts, ids: [1, 2], details: {}, keymap: {}, unsaved: false };
  };
  await readStudioKeymap(read, null, (fraction, detail, reported) => {
    if (reported) preview = reported.layouts[reported.activeLayoutIndex];
    assert.ok(fraction >= (stages.at(-1)?.fraction ?? 0) && fraction <= 1);
    stages.push({ fraction, detail });
  });
  assert.deepEqual([...new Set(stages.map(stage => stage.detail))], [
    "Reading the keyboard layout…", "Reading available actions…",
    "Reading layers and keys…", "Checking for unsaved changes…",
  ]);
});
