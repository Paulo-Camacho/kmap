// The tray: a standard keyboard to pick from, and what a key does when it is
// tapped or held. Nothing here touches the page or the keyboard; app.js does.

import { PAGE_KEYBOARD, encodeKeycode } from "./keycodes.js";

// --- the keyboard to pick from --------------------------------------------

const run = (first, count) => Array.from({ length: count }, (_, i) => first + i);
const letters = (text) => Array.from(text, (letter) => 0x04 + letter.charCodeAt(0) - 97);
const GAP = [null, 0.25];

// A compact 75% board, row by row: how far down it sits, then HID usage ids
// from left to right. [id, width] is anything but a one-unit key.
const ROWS = [
  [0, 0x29, GAP, ...run(0x3a, 4), GAP, ...run(0x3e, 4), GAP, ...run(0x42, 4), GAP, 0x4c, 0x49],
  [1.25, 0x35, ...run(0x1e, 10), 0x2d, 0x2e, [0x2a, 2], 0x4a],
  [2.25, [0x2b, 1.5], ...letters("qwertyuiop"), 0x2f, 0x30, [0x31, 1.5], 0x4b],
  [3.25, [0x39, 1.75], ...letters("asdfghjkl"), 0x33, 0x34, [0x28, 2.25], 0x4e],
  [4.25, [0xe1, 2.25], ...letters("zxcvbnm"), 0x36, 0x37, 0x38, [0xe5, 1.75], 0x52, 0x4d],
  [5.25, [0xe0, 1.25], [0xe3, 1.25], [0xe2, 1.25], [0x2c, 6.25], 0xe6, 0x65, 0xe4, 0x50, 0x51, 0x4f],
];

// Every key with its place on a board 16 units wide and 6.25 tall.
export const TRAY_KEYS = ROWS.flatMap(([y, ...keys]) => {
  let x = 0;
  return keys.flatMap((key) => {
    const [id, w] = Array.isArray(key) ? key : [key, 1];
    const at = { x, y, w };
    x += w;
    return id === null ? [] : [{ usage: encodeKeycode(PAGE_KEYBOARD, id), ...at }];
  });
});

// --- what the firmware's actions accept -----------------------------------

// Flattens every metadata set into the distinct descriptions allowed per slot.
export function paramSlots(behavior) {
  const p1 = [];
  const p2 = [];
  for (const set of behavior?.metadata ?? []) {
    p1.push(...set.param1);
    p2.push(...set.param2);
  }
  return [p1, p2];
}

export const slotHas = (descs, type) => descs.some((d) => d.type === type);

// "Mod-Tap" and "mod tap" are the same action, whoever named it.
const plainName = (behavior) => behavior.displayName.toLowerCase().replace(/[^a-z]+/g, " ").trim();

function make(behaviors, name, param1 = 0, param2 = 0) {
  for (const [behaviorId, behavior] of behaviors) {
    if (plainName(behavior) === name) return { behaviorId, param1, param2 };
  }
  return null; // this keyboard's firmware was built without it
}

// What a hold-tap does when held: press a key ("usage") or turn on a layer
// ("layer"). Null for every other kind of action.
function holdKind(behavior) {
  const [p1, p2] = paramSlots(behavior);
  if (!slotHas(p2, "hidUsage")) return null;
  return slotHas(p1, "layerId") ? "layer" : slotHas(p1, "hidUsage") ? "usage" : null;
}

// --- tap and hold ---------------------------------------------------------

export const sameBinding = (a, b) =>
  a.behaviorId === b.behaviorId && a.param1 === b.param1 && a.param2 === b.param2;

// Picks appear immediately. StudioClient acknowledges them in request order.
// Keep the undo stack separate from the count of distinct unsaved keys.
export class BindingHistory {
  #steps = [];
  #pending = [];

  get busy() {
    return this.#pending.length > 0;
  }

  get last() {
    return this.busy ? undefined : this.#steps.at(-1);
  }

  begin(layer, position, after, undo = false) {
    const before = layer.bindings[position];
    if (sameBinding(before, after)) return false;
    this.#pending.push({ layer, position, before, after, undo });
    return true;
  }

  accept() {
    const edit = this.#pending.shift();
    if (edit.undo) this.#steps.pop();
    else if (!sameBinding(edit.before, edit.after)) this.#steps.push(edit);
  }

  reject() {
    const { layer, position, before } = this.#pending.shift();
    // Another pick may already be visible on this key. Its predecessor is
    // the last accepted binding, never the rejected one.
    const next = this.#pending.find(edit => edit.layer === layer && edit.position === position);
    if (!next) return before;
    next.before = before;
    return null;
  }
}

// Splits a binding into the key a tap sends and what holding it does: a key
// ({ usage }) or a layer ({ layer }). Either is null when there is none.
// `fixed` marks an action that cannot be one half of a key, like a Bluetooth
// switch.
export function splitBinding(binding, behaviors) {
  const behavior = behaviors.get(binding.behaviorId);
  const name = behavior ? plainName(behavior) : "none";
  const kind = holdKind(behavior);
  if (kind) return { tap: binding.param2, hold: { [kind]: binding.param1 }, fixed: false };
  if (name === "key press") return { tap: binding.param1, hold: null, fixed: false };
  if (name === "momentary layer") return { tap: null, hold: { layer: binding.param1 }, fixed: false };
  return { tap: null, hold: null, fixed: name !== "none" && name !== "transparent" };
}

// The same key with another tap. One that taps and holds keeps its hold; a
// plain layer key is replaced, since nobody who turns it into Ctrl wants the
// layer back when they hold it. Like every builder here, null means the
// keyboard's firmware has no action for it.
export function withTap(binding, usage, behaviors) {
  if (holdKind(behaviors.get(binding.behaviorId))) return { ...binding, param2: usage };
  return make(behaviors, "key press", usage);
}

// The same key with another hold, or with none. What it taps stays.
export function withHold(binding, hold, behaviors) {
  const { tap } = splitBinding(binding, behaviors);
  if (!hold) return tap === null ? make(behaviors, "none") : make(behaviors, "key press", tap);
  const kind = "layer" in hold ? "layer" : "usage";
  // A hold-tap of the right kind keeps its own timing: only the hold changes.
  if (holdKind(behaviors.get(binding.behaviorId)) === kind) return { ...binding, param1: hold[kind] };
  if (kind === "layer") return tap === null ? layerKey(hold.layer, behaviors) : make(behaviors, "layer tap", hold.layer, tap);
  return tap === null ? make(behaviors, "key press", hold.usage) : make(behaviors, "mod tap", hold.usage, tap);
}

// A key that does nothing but turn on a layer while it is held.
export const layerKey = (layerId, behaviors) => make(behaviors, "momentary layer", layerId);

// --- everything else ------------------------------------------------------

// Every action one click can assign: those with nothing to fill in, named
// values, a short run of numbers, or a layer. The rest need the full form.
export function simpleActions(behaviors, layers = []) {
  const choices = (descs) => (descs.length ? descs.flatMap((desc) => {
    if (desc.type === "nil") return [["", 0]];
    if (desc.type === "constant") return [[desc.name, desc.value]];
    if (desc.type === "layerId") return layers.map((layer, i) => [layer.name || `layer ${i}`, layer.id]);
    if (desc.type === "range" && desc.value.max - desc.value.min < 10) {
      return run(desc.value.min, desc.value.max - desc.value.min + 1).map((n) => [String(n), n]);
    }
    return [];
  }) : [["", 0]]);

  const actions = [];
  for (const [behaviorId, behavior] of behaviors) {
    const sets = behavior.metadata.length ? behavior.metadata : [{ param1: [], param2: [] }];
    for (const set of sets) {
      for (const [first, param1] of choices(set.param1)) {
        for (const [second, param2] of choices(set.param2)) {
          actions.push({
            label: [behavior.displayName, first, second].filter(Boolean).join(" "),
            binding: { behaviorId, param1, param2 },
          });
        }
      }
    }
  }
  return actions;
}
