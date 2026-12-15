// QMK keycodes for VIA keyboards, translated to and from the binding shape the
// rest of kmap uses for ZMK Studio: { behaviorId, param1, param2 },
// with key parameters as ZMK keycodes ((mods << 24) | (page << 16) | usage).
//
// VIA stores one 16-bit QMK keycode per key. QMK renumbered its keycodes in
// 0.19, which VIA reports as protocol version 12, so ranges depend on the
// protocol the board speaks. Anything this table does not know survives as a
// raw "Keycode" binding, so reading and writing a key never loses its value.

import { PAGE_CONSUMER, PAGE_KEYBOARD, decodeKeycode, encodeKeycode, isModifierUsage } from "./keycodes.js";

export const NEW_KEYCODES_PROTOCOL = 12;

// Behavior ids start at 1: the editor treats id 0 as an empty slot.
export const VIA_BEHAVIOR = Object.freeze({
  KEY_PRESS: 1, TRANSPARENT: 2, NONE: 3,
  MOMENTARY: 4, LAYER_TAP: 5, TOGGLE: 6, TO: 7, ONE_SHOT_LAYER: 8, DEFAULT: 9, TAP_TOGGLE: 10,
  MOD_TAP: 11, ONE_SHOT_MOD: 12,
  MACRO: 13, CUSTOM: 14,
  BOOTLOADER: 15, REBOOT: 16, CLEAR_EEPROM: 17,
  MOUSE_BUTTON: 18, MOUSE_MOVE: 19, MOUSE_SCROLL: 20,
  RGB: 21, BACKLIGHT: 22, POWER: 23,
  RAW: 24,
});
const B = VIA_BEHAVIOR;

// QMK basic consumer keycodes and the HID consumer usage each one sends.
const CONSUMER = [
  [0xa8, 0x0e2], [0xa9, 0x0e9], [0xaa, 0x0ea], [0xab, 0x0b5], [0xac, 0x0b6], [0xad, 0x0b7],
  [0xae, 0x0cd], [0xaf, 0x183], [0xb0, 0x0b8], [0xb1, 0x18a], [0xb2, 0x192], [0xb3, 0x194],
  [0xb4, 0x221], [0xb5, 0x223], [0xb6, 0x224], [0xb7, 0x225], [0xb8, 0x226], [0xb9, 0x227],
  [0xba, 0x22a], [0xbb, 0x0b3], [0xbc, 0x0b4], [0xbd, 0x06f], [0xbe, 0x070], [0xbf, 0x19f],
  [0xc0, 0x1cb],
];
const CONSUMER_BY_QMK = new Map(CONSUMER);
const QMK_BY_CONSUMER = new Map(CONSUMER.map(([qmk, usage]) => [usage, qmk]));
const CONSUMER_MAX = Math.max(...CONSUMER.map(([, usage]) => usage));

// Constant-valued QMK keys, grouped as behaviors. Values are the keycodes for
// protocol 12+; `legacy` lists the pre-0.19 values where they differ.
const MOUSE_BUTTONS = Array.from({ length: 8 }, (_, i) => [`Button ${i + 1}`, 0xd1 + i, i < 5 ? 0xf4 + i : null]);
const MOUSE_MOVES = [["Up", 0xcd, 0xf0], ["Down", 0xce, 0xf1], ["Left", 0xcf, 0xf2], ["Right", 0xd0, 0xf3]];
const MOUSE_SCROLLS = [["Up", 0xd9, 0xf9], ["Down", 0xda, 0xfa], ["Left", 0xdb, 0xfb], ["Right", 0xdc, 0xfc]];
const RGB_KEYS = [
  ["Toggle", 0x7820], ["Mode +", 0x7821], ["Mode -", 0x7822], ["Hue +", 0x7823], ["Hue -", 0x7824],
  ["Sat +", 0x7825], ["Sat -", 0x7826], ["Bright +", 0x7827], ["Bright -", 0x7828],
  ["Speed +", 0x7829], ["Speed -", 0x782a],
].map(([name, code]) => [name, code, null]);
const BACKLIGHT_KEYS = [
  ["On", 0x7800], ["Off", 0x7801], ["Toggle", 0x7802], ["Level -", 0x7803], ["Level +", 0x7804],
  ["Step", 0x7805], ["Breathe", 0x7806],
].map(([name, code]) => [name, code, null]);
const POWER_KEYS = [["Power", 0xa5, 0xa5], ["Sleep", 0xa6, 0xa6], ["Wake", 0xa7, 0xa7]];

const CONSTANT_BEHAVIORS = [
  [B.MOUSE_BUTTON, "Mouse Button Press", "Button", MOUSE_BUTTONS],
  [B.MOUSE_MOVE, "Mouse Move", "Direction", MOUSE_MOVES],
  [B.MOUSE_SCROLL, "Mouse Scroll", "Direction", MOUSE_SCROLLS],
  [B.RGB, "RGB Underglow", "Action", RGB_KEYS],
  [B.BACKLIGHT, "Backlight", "Action", BACKLIGHT_KEYS],
  [B.POWER, "Power Control", "Action", POWER_KEYS],
];

// Fixed single keys.
const SINGLE = {
  [B.BOOTLOADER]: { modern: 0x7c00, legacy: 0x5c00 },
  [B.REBOOT]: { modern: 0x7c01, legacy: null },
  [B.CLEAR_EEPROM]: { modern: 0x7c03, legacy: null },
};

// Layer keys: base keycode and the highest layer each form can address.
function layerRanges(protocol) {
  return protocol >= NEW_KEYCODES_PROTOCOL
    ? {
      [B.TO]: [0x5200, 31], [B.MOMENTARY]: [0x5220, 31], [B.DEFAULT]: [0x5240, 31],
      [B.TOGGLE]: [0x5260, 31], [B.ONE_SHOT_LAYER]: [0x5280, 31], [B.TAP_TOGGLE]: [0x52c0, 31],
    }
    : {
      // Legacy TO() also carries "activate on press" (0x10) above the layer.
      [B.TO]: [0x5010, 15], [B.MOMENTARY]: [0x5100, 15], [B.DEFAULT]: [0x5200, 15],
      [B.TOGGLE]: [0x5300, 15], [B.ONE_SHOT_LAYER]: [0x5400, 15], [B.TAP_TOGGLE]: [0x5800, 15],
    };
}

function ranges(protocol) {
  const modern = protocol >= NEW_KEYCODES_PROTOCOL;
  return {
    modern,
    modTap: modern ? 0x2000 : 0x6000,
    oneShotMod: modern ? 0x52a0 : 0x5500,
    macro: modern ? [0x7700, 128] : [0x5f12, 16],
    custom: modern ? [0x7e00, 64] : [0x5f80, 16],
  };
}

// --- modifiers ---------------------------------------------------------------

// QMK packs modifiers in 5 bits: Ctrl, Shift, Alt, GUI, plus a "right hand"
// flag that applies to all of them. ZMK uses one bit per side.
export function qmkModsToZmk(mods5) {
  const bits = mods5 & 0x0f;
  return mods5 & 0x10 ? bits << 4 : bits;
}

export function zmkModsToQmk(mods8) {
  const left = mods8 & 0x0f;
  const right = (mods8 >> 4) & 0x0f;
  if (left && right) throw new Error("VIA keyboards cannot combine left- and right-hand modifiers on one key");
  return right ? 0x10 | right : left;
}

// A modifier set as one ZMK keycode: the first modifier is the key, any
// others ride along as explicit modifiers (LCTRL + LS() for Ctrl+Shift).
function modsAsKeycode(mods5) {
  const mods8 = qmkModsToZmk(mods5);
  if (!mods8) return 0;
  const low = Math.log2(mods8 & -mods8);
  return encodeKeycode(PAGE_KEYBOARD, 0xe0 + low, mods8 & ~(1 << low));
}

function keycodeAsMods(value, what) {
  const { mods, page, id } = decodeKeycode(value);
  if (page !== PAGE_KEYBOARD || !isModifierUsage(id)) throw new Error(`${what} must be a modifier key such as Shift or Ctrl`);
  return zmkModsToQmk(mods | (1 << (id - 0xe0)));
}

// --- basic keys ------------------------------------------------------------

// A QMK basic keycode (0x00-0xFF) as a ZMK keycode, or null when it is not a
// plain keyboard or consumer key.
function basicToUsage(basic, mods8 = 0) {
  if ((basic >= 0x04 && basic <= 0xa4) || isModifierUsage(basic)) return encodeKeycode(PAGE_KEYBOARD, basic, mods8);
  const consumer = CONSUMER_BY_QMK.get(basic);
  return consumer ? encodeKeycode(PAGE_CONSUMER, consumer, mods8) : null;
}

// A ZMK keycode as a QMK basic keycode plus 5-bit modifiers.
function usageToBasic(value) {
  const { mods, page, id } = decodeKeycode(value);
  let basic = null;
  if (page === PAGE_KEYBOARD && ((id >= 0x04 && id <= 0xa4) || isModifierUsage(id))) basic = id;
  if (page === PAGE_CONSUMER) basic = QMK_BY_CONSUMER.get(id) ?? null;
  if (basic === null) throw new Error("this key has no QMK equivalent a VIA keyboard can store");
  return { basic, mods5: zmkModsToQmk(mods) };
}

// --- behaviors -------------------------------------------------------------

const hidUsage = (name) => ({ name, type: "hidUsage", value: { keyboardMax: 0xe7, consumerMax: CONSUMER_MAX } });
const layerId = (name = "Layer") => ({ name, type: "layerId", value: null });
const range = (name, min, max) => ({ name, type: "range", value: { min, max } });
const constant = (name, value) => ({ name, type: "constant", value });
const set = (param1 = [], param2 = []) => ({ param1, param2 });

// The behavior list a VIA keyboard offers, in the same shape ZMK Studio
// reports its behaviors. Ranges follow what this keyboard can store.
export function buildViaBehaviors({ protocol = NEW_KEYCODES_PROTOCOL, macroCount = 0, customKeycodes = [] } = {}) {
  const r = ranges(protocol);
  const legacyOk = (entry) => r.modern || entry[2] !== null;
  const list = [
    { id: B.KEY_PRESS, displayName: "Key Press", metadata: [set([hidUsage("Key")])] },
    { id: B.TRANSPARENT, displayName: "Transparent", metadata: [] },
    { id: B.NONE, displayName: "None", metadata: [] },
    { id: B.MOMENTARY, displayName: "Momentary Layer", metadata: [set([layerId()])] },
    { id: B.LAYER_TAP, displayName: "Layer Tap", metadata: [set([layerId("Hold for layer")], [hidUsage("Tap for key")])] },
    { id: B.TOGGLE, displayName: "Toggle Layer", metadata: [set([layerId()])] },
    { id: B.TO, displayName: "To Layer", metadata: [set([layerId()])] },
    { id: B.ONE_SHOT_LAYER, displayName: "Sticky Layer", metadata: [set([layerId()])] },
    { id: B.DEFAULT, displayName: "Default Layer", metadata: [set([layerId()])] },
    { id: B.TAP_TOGGLE, displayName: "Layer Tap-Toggle", metadata: [set([layerId()])] },
    { id: B.MOD_TAP, displayName: "Mod-Tap", metadata: [set([hidUsage("Hold for modifier")], [hidUsage("Tap for key")])] },
    { id: B.ONE_SHOT_MOD, displayName: "Sticky Key", metadata: [set([hidUsage("Modifier")])] },
    { id: B.BOOTLOADER, displayName: "Bootloader", metadata: [] },
    { id: B.RAW, displayName: "Keycode", metadata: [set([range("QMK keycode", 0, 0xffff)])], hex: true },
  ];
  if (r.modern) {
    list.push(
      { id: B.REBOOT, displayName: "Reset", metadata: [] },
      { id: B.CLEAR_EEPROM, displayName: "Clear EEPROM", metadata: [] },
    );
  }
  if (macroCount > 0) {
    list.push({ id: B.MACRO, displayName: "Macro", metadata: [set([range("Macro", 0, Math.min(macroCount, r.macro[1]) - 1)])] });
  }
  const customs = customKeycodes.slice(0, r.custom[1]);
  list.push({
    id: B.CUSTOM,
    displayName: "Custom Key",
    metadata: [set(customs.length
      ? customs.map((key, index) => constant(key.shortName || key.name || key.title || `Custom ${index}`, index))
      : [range("Custom key", 0, r.custom[1] - 1)])],
  });
  for (const [id, displayName, label, entries] of CONSTANT_BEHAVIORS) {
    const usable = entries.filter(legacyOk);
    if (usable.length) list.push({ id, displayName, metadata: [set(usable.map(([name], index) => constant(name, index)))] });
  }
  return list;
}

// --- decode: QMK keycode -> binding ---------------------------------------------

const binding = (behaviorId, param1 = 0, param2 = 0) => ({ behaviorId, param1: param1 >>> 0, param2: param2 >>> 0 });

export function qmkToBinding(code, { protocol = NEW_KEYCODES_PROTOCOL, macroCount = 0, customKeycodes = [] } = {}) {
  const r = ranges(protocol);
  code &= 0xffff;

  if (code === 0x0000) return binding(B.NONE);
  if (code === 0x0001) return binding(B.TRANSPARENT);

  if (code <= 0x00ff) {
    const usage = basicToUsage(code);
    if (usage !== null) return binding(B.KEY_PRESS, usage);
    for (const [id, , , entries] of CONSTANT_BEHAVIORS) {
      const index = entries.findIndex(([, modern, legacy]) => (r.modern ? modern : legacy) === code);
      if (index >= 0) return binding(id, entries.filter((entry) => r.modern || entry[2] !== null).indexOf(entries[index]));
    }
    return binding(B.RAW, code);
  }

  // Modifiers held with a basic key: LCTL(KC_C).
  if (code <= 0x1fff) {
    const usage = basicToUsage(code & 0xff, qmkModsToZmk((code >> 8) & 0x1f));
    return usage === null ? binding(B.RAW, code) : binding(B.KEY_PRESS, usage);
  }

  if (code >= r.modTap && code <= r.modTap + 0x1fff) {
    const tap = basicToUsage(code & 0xff);
    const hold = modsAsKeycode((code >> 8) & 0x1f);
    return tap === null || !hold ? binding(B.RAW, code) : binding(B.MOD_TAP, hold, tap);
  }

  if (code >= 0x4000 && code <= 0x4fff) {
    const tap = basicToUsage(code & 0xff);
    return tap === null ? binding(B.RAW, code) : binding(B.LAYER_TAP, (code >> 8) & 0x0f, tap);
  }

  for (const [id, [base, max]] of Object.entries(layerRanges(protocol))) {
    // Legacy TO() is matched on its whole 0x5000 block: older firmware may set other timing bits.
    if (!r.modern && Number(id) === B.TO && code >= 0x5000 && code <= 0x50ff) return binding(B.TO, code & 0x0f);
    if (code >= base && code <= base + max) return binding(Number(id), code - base);
  }

  if (code >= r.oneShotMod && code <= r.oneShotMod + 0x1f) {
    const mods = modsAsKeycode(code & 0x1f);
    return mods ? binding(B.ONE_SHOT_MOD, mods) : binding(B.RAW, code);
  }

  const [macroBase, macroMax] = r.macro;
  if (code >= macroBase && code < macroBase + Math.min(macroMax, macroCount)) {
    return binding(B.MACRO, code - macroBase);
  }
  const [customBase, customMax] = r.custom;
  if (code >= customBase && code < customBase + customMax) {
    const index = code - customBase;
    return customKeycodes.length && index >= customKeycodes.length ? binding(B.RAW, code) : binding(B.CUSTOM, index);
  }

  for (const [id, codes] of Object.entries(SINGLE)) {
    if ((r.modern ? codes.modern : codes.legacy) === code) return binding(Number(id));
  }
  for (const [id, , , entries] of CONSTANT_BEHAVIORS) {
    const usable = entries.filter((entry) => r.modern || entry[2] !== null);
    const index = usable.findIndex(([, modern, legacy]) => (r.modern ? modern : legacy) === code);
    if (index >= 0) return binding(id, index);
  }
  return binding(B.RAW, code);
}

// --- encode: binding -> QMK keycode -------------------------------------------

export function bindingToQmk(b, { protocol = NEW_KEYCODES_PROTOCOL, macroCount = 0, customKeycodes = [] } = {}) {
  const r = ranges(protocol);
  const id = b.behaviorId;
  const layer = (max) => {
    if (b.param1 > max) throw new Error(`this kind of layer key can only reach layers 0-${max}`);
    return b.param1;
  };

  switch (id) {
    case B.NONE: return 0x0000;
    case B.TRANSPARENT: return 0x0001;
    case B.KEY_PRESS: {
      const { basic, mods5 } = usageToBasic(b.param1);
      return (mods5 << 8) | basic;
    }
    case B.MOD_TAP: {
      const mods5 = keycodeAsMods(b.param1, "the hold half of a mod-tap");
      const { basic, mods5: tapMods } = usageToBasic(b.param2);
      if (tapMods) throw new Error("the tap half of a mod-tap must be a plain key, without modifiers");
      return r.modTap | (mods5 << 8) | basic;
    }
    case B.LAYER_TAP: {
      const { basic, mods5 } = usageToBasic(b.param2);
      if (mods5) throw new Error("the tap half of a layer-tap must be a plain key, without modifiers");
      return 0x4000 | (layer(15) << 8) | basic;
    }
    case B.ONE_SHOT_MOD: return r.oneShotMod | keycodeAsMods(b.param1, "a sticky key");
    case B.MACRO: {
      const max = Math.min(macroCount, r.macro[1]);
      if (b.param1 >= max) throw new Error(max ? `this keyboard has macros 0-${max - 1}` : "this keyboard has no macros");
      return r.macro[0] + b.param1;
    }
    case B.CUSTOM: {
      const max = customKeycodes.length || r.custom[1];
      if (b.param1 >= max) throw new Error(`this keyboard has custom keys 0-${max - 1}`);
      return r.custom[0] + b.param1;
    }
    case B.RAW:
      if (b.param1 > 0xffff) throw new Error("a QMK keycode is a number from 0 to 65535 (0xFFFF)");
      return b.param1;
    default: break;
  }

  const layerForm = layerRanges(protocol)[id];
  if (layerForm) return layerForm[0] + layer(layerForm[1]);

  const single = SINGLE[id];
  if (single) {
    const code = r.modern ? single.modern : single.legacy;
    if (code === null) throw new Error("this keyboard's firmware has no such key");
    return code;
  }

  const group = CONSTANT_BEHAVIORS.find(([groupId]) => groupId === id);
  if (group) {
    const entry = group[3].filter((e) => r.modern || e[2] !== null)[b.param1];
    if (!entry) throw new Error("unknown choice for this key");
    return r.modern ? entry[1] : entry[2];
  }
  throw new Error(`behavior ${id} is not available on VIA keyboards`);
}
