import { keyboardPreview, keycap, keycapArt } from "./wordmark.js";
import { StudioClient } from "./client.js";
import { BatteryMonitor, deviceKey, isStudioReady, selectBluetoothDevice } from "./battery.js";
import { parseCombos, writeCombos, comboAppliesToLayer } from "./combos.js";
import { parseKeymapLayerNames, parseKeyPositions } from "./keymap-layers.js";
import { positionKind, positionLabel } from "./labels.js";
import { staticEyelashLayout } from "./physical-layout.js";
import { BEHAVIOR_HELP, BINDING_EXAMPLES, scanLocalBehaviors } from "./bindings.js";
import { core, keymap as keymapReq } from "./messages.js";
import { readStudioKeymap, hasCompleteBindings } from "./keymap-read.js";
import { connectionView, describeStudioFailure } from "./connection-status.js";
import {
  BindingHistory, TRAY_KEYS, layerKey, paramSlots, sameBinding, simpleActions, slotHas, splitBinding, withHold, withTap,
} from "./tray.js";
import {
  MODIFIERS, MODIFIER_KEYS, PAGE_CONSUMER, PAGE_KEYBOARD,
  behaviorAbbreviation, bindingKind, constantAbbreviation, decodeKeycode, encodeKeycode, keyGlyph, keycodeName,
  shiftedTwin, usageForEventCode, usageGroups,
} from "./keycodes.js";

const $ = (id) => document.getElementById(id);
const client = new StudioClient();
const REPO_KEYBOARD_NAME = "Eyelash Corne";

const state = {
  changingLayers: false,
  keymap: null,
  layouts: null,
  behaviors: new Map(),
  behaviorEpoch: null,
  layerIndex: 0,
  keyPosition: null,
  slot: "tap",         // the half of the key the tray is setting: "tap" or "hold"
  withMods: 0,         // modifiers to add to the next key picked
  trayForm: false,     // the tray shows the full form instead of its keyboard
  dirty: false,
  changed: new Map(),  // keys not saved yet, each with its last saved binding
  history: new BindingHistory(),
  // Combos are not part of the RPC protocol; they come from the .keymap file.
  keymapText: null,
  keymapPath: "",
  keymapLayerNames: [],
  combos: [],
  comboSelected: null,
  comboDraft: null,
  comboError: "",
  typing: false,
  connecting: false,
  switching: false,
  connectingTransport: null,
  connectionFailure: null,
  studioVerified: false,
  loadingKeymap: null,
  reconnecting: false,
  disconnectRequested: false,
  saving: false,
  locked: false,
  pressed: new Set(),
  recentKeys: [],
  deviceName: "",
  selectedBluetoothKey: "",
  autoBluetoothKey: "",
  panel: "keymap",
  corneTools: false,
  bluetooth: {
    state: "starting",
    name: "",
    address: "",
    split: undefined,
    studioBle: false,
    levels: new Map(),
    reason: "",
    updatedAt: null,
    devices: [],
  },
};

function bluetoothDevices() {
  const bluetooth = state.bluetooth;
  const devices = bluetooth.devices ?? [];
  return devices.length || !bluetooth.name ? devices : [{
    ...bluetooth, connected: bluetooth.state === "on", levels: Object.fromEntries(bluetooth.levels),
  }];
}

function activeBluetoothDevice() {
  // USB Studio does not establish the identity of any nearby Bluetooth board.
  if (client.transport === "usb") return null;
  return selectBluetoothDevice(bluetoothDevices(), state.selectedBluetoothKey, client.bluetooth?.address, state.autoBluetoothKey);
}

function activeKeyboardName() {
  if (client.connected && state.deviceName) return state.deviceName;
  return activeBluetoothDevice()?.name || "Keyboard";
}

function unlockHint() {
  const name = activeKeyboardName();
  if (name.toLowerCase() === "photon") return "Hold Fn and Right Alt, then tap Enter.";
  if (name.toLowerCase() === REPO_KEYBOARD_NAME.toLowerCase()) return "Hold Fn and press the top-left key.";
  return `Press the Studio unlock key on ${name}.`;
}

function isRepoKeyboardActive() {
  return state.corneTools && activeKeyboardName().trim().toLowerCase() === REPO_KEYBOARD_NAME.toLowerCase();
}

// --- logging --------------------------------------------------------------

// Everything lands in the activity log, which opens from the menu. Outcomes the
// user is waiting on ("ok", "error") also surface as a toast, so nothing
// important hides in a panel that happens to be closed. Pass
// { toast: false } when a progress toast already reports the outcome.
function log(msg, kind = "", { toast = true } = {}) {
  const text = String(msg);
  const line = document.createElement("div");
  line.textContent = `${new Date().toLocaleTimeString()}  ${text}`;
  if (kind) line.className = kind;
  $("log").prepend(line);
  while ($("log").childElementCount > 80) $("log").lastElementChild.remove();
  if (kind && toast) notify({ kind, title: text });
}

// --- toasts ---------------------------------------------------------------
//
// One component for every notice the app shows. A toast has a kind, a title
// and an optional message, and returns a handle so long work can report as it
// goes:
//
//   const t = notify({ kind: "busy", title: "Connecting", message: "Opening Bluetooth…" });
//   t.update({ message: "Loading keys…", progress: 0.4 });
//   t.success("Connected", "4 layers ready");   // or t.fail(title, message)
//
// Kinds: info, ok, warn, error, and busy (stays until resolved).
// `progress` is 0-1 for a determinate bar, or true for an indeterminate one.
// Toasts pause while hovered; errors and warnings stay up longer.

const TOAST_LIMIT = 4;
const TOAST_TIMEOUT = { info: 4000, ok: 3500, warn: 8000, error: 9000, busy: 0 };
const TOAST_LABELS = { info: "[i]", ok: "[OK]", warn: "[!]", error: "[ERR]", busy: "[..]" };
const capitalize = (text) => text ? text.charAt(0).toUpperCase() + text.slice(1) : text;

function notify({ kind = "info", title = "", message = "", progress = null, timeout } = {}) {
  const host = $("toasts");
  const el = document.createElement("div");
  el.className = "toast";
  const icon = Object.assign(document.createElement("span"), { className: "toast-icon" });
  icon.setAttribute("aria-hidden", "true");
  const body = Object.assign(document.createElement("div"), { className: "toast-body" });
  const titleEl = Object.assign(document.createElement("strong"), { className: "toast-title" });
  const messageEl = Object.assign(document.createElement("span"), { className: "toast-message" });
  body.append(titleEl, messageEl);
  const close = Object.assign(document.createElement("button"), { className: "ghost toast-close", type: "button", textContent: "\u00d7" });
  close.setAttribute("aria-label", "Dismiss notification");
  const bar = Object.assign(document.createElement("span"), { className: "toast-progress" });
  el.append(icon, body, close, bar);

  let timer = null;
  let current = { kind, timeout };
  let gone = false;
  const dismiss = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 220);
  };
  const arm = () => {
    clearTimeout(timer);
    const ms = current.timeout ?? TOAST_TIMEOUT[current.kind] ?? 4000;
    if (ms > 0) timer = setTimeout(dismiss, ms);
  };
  const handle = {
    update(next = {}) {
      if (gone) return handle;
      if (next.kind) {
        current = { kind: next.kind, timeout: next.timeout };
        el.dataset.kind = next.kind;
        icon.textContent = TOAST_LABELS[next.kind] ?? "";
        el.setAttribute("role", next.kind === "error" ? "alert" : "status");
        arm();
      }
      if (next.title !== undefined) titleEl.textContent = capitalize(String(next.title));
      if (next.message !== undefined) {
        messageEl.textContent = capitalize(String(next.message ?? ""));
        messageEl.hidden = !next.message;
      }
      if (next.progress !== undefined) {
        const indeterminate = next.progress === true;
        bar.hidden = next.progress === null || next.progress === false;
        el.classList.toggle("indeterminate", indeterminate);
        if (!indeterminate && typeof next.progress === "number") {
          bar.style.setProperty("--progress", String(Math.max(0, Math.min(1, next.progress))));
        }
      }
      return handle;
    },
    success(title, message = "") { return handle.update({ kind: "ok", title, message, progress: null }); },
    fail(title, message = "") { return handle.update({ kind: "error", title, message, progress: null }); },
    warn(title, message = "") { return handle.update({ kind: "warn", title, message, progress: null }); },
    dismiss,
    element: el,
  };

  handle.update({ kind, title, message, progress, timeout });
  // Hovering holds a toast so it can be read; leaving restarts its clock.
  el.addEventListener("mouseenter", () => clearTimeout(timer));
  el.addEventListener("mouseleave", arm);
  close.addEventListener("click", dismiss);
  // A finished toast also goes away when clicked; one still working does not.
  el.addEventListener("click", (event) => {
    if (event.target !== close && current.kind !== "busy") dismiss();
  });

  host.append(el);
  // Make room by dropping the oldest finished toasts, never one still working.
  const live = [...host.children].filter((t) => !t.classList.contains("leaving"));
  for (const old of live) {
    if (host.querySelectorAll(".toast:not(.leaving)").length <= TOAST_LIMIT) break;
    if (old !== el && old.dataset.kind !== "busy") old.remove();
  }
  return handle;
}

// Runs one change behind a progress toast: a progress indicator while it works, then the
// outcome. `work(toast)` may update the toast (progress, message) and returns
// { title, message } for the success notice, or nothing to just close it.
// A thrown error becomes the failure notice and an activity log entry.
async function withToast({ title, message = "", failTitle = "Something went wrong" }, work) {
  const toast = notify({ kind: "busy", title, message, progress: true });
  try {
    const done = await work(toast);
    if (done) {
      toast.success(done.title, done.message ?? "");
      log(done.log ?? done.title, "ok", { toast: false });
    } else {
      toast.dismiss();
    }
    return done;
  } catch (err) {
    toast.fail(failTitle, err.message);
    log(`${failTitle}: ${err.message}`, "error", { toast: false });
    return null;
  }
}

const quoted = (text) => `\u201c${text}\u201d`;
const layerLabel = (layer, index) => layer?.name || `Layer ${index}`;

$("log-toggle").addEventListener("click", () => {
  const open = $("log").hidden;
  $("log").hidden = !open;
  $("log-toggle").setAttribute("aria-expanded", String(open));
});

// --- dialogs --------------------------------------------------------------
//
// In-page replacements for confirm() and prompt(): same blocking question,
// but styled, labelled with the action, and not suppressible by the browser.

// Resolves the question that is currently open. Answers are delivered straight
// from the controls rather than from the dialog's `close` event, which the
// browser may dispatch late enough for two questions to share one answer.
let settleDialog = null;

function openDialog({ title, body = "", confirmLabel = "OK", danger = false, input = null }) {
  const dialog = $("dialog");
  const dismissed = input === null ? false : null;
  // A second question while one is open would orphan the first promise.
  if (settleDialog) return Promise.resolve(dismissed);

  $("dialog-title").textContent = title;
  $("dialog-body").textContent = body;
  $("dialog-body").hidden = !body;
  const field = $("dialog-input");
  field.hidden = input === null;
  field.value = input?.value ?? "";
  field.placeholder = input?.placeholder ?? "";
  if (input?.maxLength) field.maxLength = input.maxLength;
  else field.removeAttribute("maxlength");
  const ok = $("dialog-ok");
  ok.textContent = confirmLabel;
  ok.className = `primary${danger ? " danger" : ""}`;

  return new Promise((resolve) => {
    settleDialog = (accepted) => {
      settleDialog = null;
      if (dialog.open) dialog.close();
      resolve(accepted ? (input === null ? true : field.value) : dismissed);
    };
    dialog.showModal();
    if (input !== null) field.select();
    else ok.focus();
  });
}

$("dialog-cancel").addEventListener("click", () => settleDialog?.(false));
// Enter in the text field and the confirm button both submit the form.
$("dialog").querySelector("form").addEventListener("submit", (event) => {
  event.preventDefault();
  settleDialog?.(true);
});
// Escape is a "no".
$("dialog").addEventListener("cancel", () => settleDialog?.(false));

const confirmDialog = (title, body, options = {}) => openDialog({ title, body, ...options });
const promptDialog = (title, options = {}) =>
  openDialog({ title, input: { value: options.value ?? "", ...options }, confirmLabel: options.confirmLabel ?? "Save" });

// --- protocol helpers -----------------------------------------------------

const send = (subsystem, body, { bulk = false } = {}) =>
  client.request(subsystem, body, bulk && client.transport === "bluetooth" ? 20000 : undefined);

function editorReady() {
  return client.connected && !state.locked && !state.loadingKeymap
    && hasCompleteBindings(activeLayout(), state.keymap);
}

function canEdit() {
  return editorReady() && !state.changingLayers && !state.saving;
}

function canPersist() {
  return canEdit() && state.dirty && !state.history.busy;
}

function checkEditorSession(epoch) {
  if (!client.connected || client.connectionEpoch !== epoch) throw new Error("The editor disconnected. Reconnect to your keyboard.");
}

function useLayouts(layouts) {
  if (state.layouts?.activeLayoutIndex !== layouts.activeLayoutIndex) {
    // Positions (including the original bindings for change markers) are
    // relative to the active physical layout. The board owns the dirty bit.
    state.changed.clear();
    state.pressed.clear();
    state.keyPosition = null;
  }
  state.layouts = layouts;
}

function useKeymap(keymap) {
  state.history = new BindingHistory();
  state.keymap = keymap;
  if (state.layerIndex >= keymap.layers.length) state.layerIndex = 0;
}

async function loadKeymap(epoch = client.connectionEpoch) {
  checkEditorSession(epoch);
  const res = await send("keymap", keymapReq.getKeymap(), { bulk: true });
  checkEditorSession(epoch);
  useKeymap(res.keymap);
}

async function refreshDirty(epoch = client.connectionEpoch) {
  checkEditorSession(epoch);
  const res = await send("keymap", keymapReq.checkUnsavedChanges());
  checkEditorSession(epoch);
  if (!state.history.busy) setDirty(res.unsaved);
}

function renderKeymapActions() {
  const keymap = state.panel === "keymap";
  const dirty = state.dirty || state.saving;
  $("keymap-actions").hidden = !editorReady() || (!keymap && !dirty);
  const status = $("save-status");
  const text = dirty ? (state.changed.size ? `${state.changed.size} unsaved` : "Unsaved") : "Saved";
  if (status.textContent !== text) status.textContent = text;
  status.classList.toggle("unsaved", dirty);

  const persistable = canPersist();
  $("save").disabled = !persistable;
  $("discard").disabled = !persistable;

  const last = state.history.last;
  $("undo").hidden = !keymap;
  $("undo").disabled = !canEdit() || state.typing || !last;
  $("undo").title = last
    ? `Restore ${bindingLabel(last.before).title} on ${layerLabel(last.layer, layerIndexOf(last.layer.id))} (Ctrl+Z)`
    : "Undo the last key change (Ctrl+Z)";
}

function setDirty(dirty) {
  state.dirty = dirty;
  if (!dirty && state.changed.size) { // saved, undone, or disconnected
    state.changed.clear();
    renderKeyboard();
  }
  renderKeymapActions();
}

// Reads everything the editor needs. onProgress gets 0-1: the behavior
// details are most of the requests, so they carry most of the bar.
async function loadAll() {
  const epoch = client.connectionEpoch;
  const loading = { detail: "Reading the keyboard layout…", progress: 0 };
  const checkLoad = () => {
    checkEditorSession(epoch);
    if (state.locked || state.loadingKeymap !== loading) throw new Error("The keymap read was interrupted. Refresh to try again.");
  };
  const read = async (subsystem, body, options) => {
    checkLoad();
    const response = await send(subsystem, body, options);
    checkLoad();
    return response;
  };
  const onProgress = (progress, detail, layouts) => {
    checkLoad();
    if (layouts) loading.layout = layouts.layouts[layouts.activeLayoutIndex];
    loading.progress = progress;
    loading.detail = detail;
    $("connection-progress").value = progress;
    if ($("connection-detail").textContent !== detail) $("connection-detail").textContent = detail;
    renderPreview(loading.layout ?? activeLayout(), progress);
  };
  state.loadingKeymap = loading;
  state.connectionFailure = null;
  renderDevice();
  setDirty(state.dirty);
  renderAll();
  try {
    const cached = state.behaviorEpoch === epoch ? state.behaviors : null;
    // Bluetooth can show the unlock prompt using the name from Linux.
    // Confirm the firmware identity before enabling any editing tools.
    if (client.bluetooth && cached === null) {
      const { info } = await read("core", core.getDeviceInfo());
      state.deviceName = info.name;
    }
    const { layouts, catalog, keymap, unsaved } = await readStudioKeymap(read, cached, onProgress);
    checkLoad();
    useLayouts(layouts);
    state.behaviors = catalog;
    state.behaviorEpoch = epoch;
    useKeymap(keymap);
    state.reconnecting = false;
    state.connectionFailure = null;
    setDirty(unsaved);
    $("connection-progress").value = 1;
  } finally {
    if (state.loadingKeymap === loading) {
      state.loadingKeymap = null;
      renderDevice();
      setDirty(state.dirty);
      renderAll();
    }
  }
}

// --- behavior/parameter metadata ------------------------------------------

// The picker's shifted-symbol entries (TILDE, EXCL, ...) are LSFT(<key>).
const SHIFTED_ENTRY_MODS = 0x02;
const FRIENDLY_KEYS = {
  RET: "Enter", ESC: "Escape", BSPC: "Backspace", TAB: "Tab", SPACE: "Space", CAPS: "Caps Lock",
  INS: "Insert", DEL: "Delete", PG_UP: "Page up", PG_DN: "Page down", PSCRN: "Screenshot",
  SLCK: "Scroll Lock", PAUSE_BREAK: "Pause / Break", LCTRL: "Left Ctrl", RCTRL: "Right Ctrl",
  LSHFT: "Left Shift", RSHFT: "Right Shift", LALT: "Left Alt", RALT: "Right Alt",
  LGUI: "Left Super / Command", RGUI: "Right Super / Command", NONE: "No key",
  C_VOL_UP: "Volume up", C_VOL_DN: "Volume down", C_MUTE: "Mute audio", C_PP: "Play / pause",
  C_PLAY: "Play", C_PAUSE: "Pause", C_STOP: "Stop playback", C_NEXT: "Next track", C_PREV: "Previous track",
  C_FF: "Fast forward", C_RW: "Rewind", C_RECORD: "Record", C_EJECT: "Eject",
  C_BRI_UP: "Brightness up", C_BRI_DN: "Brightness down", C_AL_MAIL: "Open email",
  C_AL_CALC: "Open calculator", C_AL_MY_COMPUTER: "Open file browser", C_AL_CCC: "Open system controls",
  C_AC_SEARCH: "Search", C_AC_HOME: "Browser home", C_AC_BACK: "Browser back", C_AC_FORWARD: "Browser forward",
  C_AC_STOP: "Stop loading", C_AC_REFRESH: "Refresh page", C_AC_BOOKMARKS: "Bookmarks",
  K_VOL_UP: "Volume up (keyboard)", K_VOL_DN: "Volume down (keyboard)", K_MUTE: "Mute (keyboard)",
  K_COPY: "Copy", K_CUT: "Cut", K_PASTE: "Paste", K_UNDO: "Undo", K_FIND: "Find", K_APP: "Context menu",
};

const friendlyKey = (usage) => FRIENDLY_KEYS[keycodeName(usage)] ?? keyGlyph(usage);

// Layer keys point at a layer by its id, which stays the same when layers move.
const layerIndexOf = (id) => state.keymap?.layers.findIndex((layer) => layer.id === id) ?? -1;

// A keycap-sized label: what the key does, with the behavior only spelled out
// when it is not a plain key press. `title` carries the unabbreviated truth.
function bindingLabel(binding) {
  const behavior = state.behaviors.get(binding.behaviorId);
  if (!behavior) {
    return binding.behaviorId === 0
      ? { main: "\u00b7", sub: "", dim: true, title: "empty" }
      : { main: "?", sub: "", dim: true, title: `unknown behavior #${binding.behaviorId}` };
  }

  const name = behavior.displayName;
  const lower = name.trim().toLowerCase();
  if (lower === "transparent") return { main: "\u25bd", sub: "", dim: true, title: "Transparent" };
  if (lower === "none") return { main: "\u2715", sub: "", dim: true, title: "None" };

  // Two actions on one key: what a tap sends, with what holding does under it.
  const { tap, hold } = splitBinding(binding, state.behaviors);
  if (tap !== null && hold) {
    const index = hold.layer === undefined ? null : layerIndexOf(hold.layer);
    const held = index === null ? friendlyKey(hold.usage) : `${layerLabel(state.keymap.layers[index], hold.layer)} layer`;
    return {
      main: keyGlyph(tap),
      sub: index === null ? keyGlyph(hold.usage) : layerLabel(state.keymap.layers[index], hold.layer),
      kind: index === null ? bindingKind(name) : "layer",
      layer: index,
      dim: false,
      title: `${friendlyKey(tap)} \u00b7 ${held} when held`,
    };
  }

  const [p1] = paramSlots(behavior);

  if (slotHas(p1, "hidUsage")) {
    const isKeyPress = lower === "key press";
    return {
      top: isKeyPress ? shiftedTwin(binding.param1) : null,
      main: keyGlyph(binding.param1),
      sub: isKeyPress ? "" : behaviorAbbreviation(name),
      kind: bindingKind(name, binding.param1),
      dim: false,
      title: `${name} \u00b7 ${FRIENDLY_KEYS[keycodeName(binding.param1)] ?? keycodeName(binding.param1)}`,
    };
  }

  if (slotHas(p1, "layerId")) {
    const index = layerIndexOf(binding.param1);
    const layer = state.keymap?.layers[index];
    return {
      main: layer?.name || `L${binding.param1}`,
      sub: behaviorAbbreviation(name),
      kind: "layer",
      layer: index < 0 ? null : index,
      dim: false,
      title: `${name} \u00b7 ${layerLabel(layer, binding.param1)}`,
    };
  }

  // A named constant (&bt BT_CLR_ALL, &out OUT_USB) reads as its name, not
  // as the raw number the firmware happens to give it.
  const constant = p1.find((d) => d.type === "constant" && d.value === binding.param1);
  if (constant?.name) {
    // Only the set this constant belongs to says whether a second parameter
    // (a profile index) means anything for it.
    const set = (behavior.metadata ?? []).find((m) =>
      m.param1.some((d) => d.type === "constant" && d.value === binding.param1),
    );
    const takesIndex = (set?.param2 ?? []).some((d) => d.type === "range");
    const short = constantAbbreviation(constant.name);
    return {
      main: takesIndex ? `${short} ${binding.param2}` : short,
      sub: behaviorAbbreviation(name),
      kind: bindingKind(name),
      dim: false,
      title: `${name} \u00b7 ${constant.name}${takesIndex ? ` ${binding.param2}` : ""}`,
    };
  }

  if (p1.length === 0) {
    return { main: behaviorAbbreviation(name), sub: "", kind: bindingKind(name), dim: false, title: name };
  }

  return { main: String(binding.param1), sub: behaviorAbbreviation(name), kind: bindingKind(name), dim: false, title: name };
}

// --- rendering ------------------------------------------------------------

function renderAll() {
  renderWorkspace();
  renderLayers();
  renderLayoutSelect();
  renderPicks();
  renderTray();
  renderKeyboard();
  renderCombos();
  renderComboEditor();
}

// A layer as a picture of the board: filled where it has a key of its own.
function layerPicture(layer, layout) {
  const { minX, minY, width, height } = boardBounds(layout.keys);
  const keys = layout.keys.map((key, position) => {
    const binding = layer.bindings[position];
    const unset = !binding || bindingLabel(binding).dim;
    const turned = key.r ? ` transform="rotate(${key.r / 100} ${key.rx} ${key.ry})"` : "";
    return `<rect x="${key.x + 7}" y="${key.y + 7}" width="${key.width - 14}" height="${key.height - 14}" rx="16"${turned}${unset ? ' class="unset"' : ""}/>`;
  });
  return `<svg class="layer-picture" viewBox="${minX} ${minY} ${width} ${height}" aria-hidden="true">${keys.join("")}</svg>`;
}

function renderLayers() {
  const host = $("layers");
  host.textContent = "";
  const layers = state.keymap?.layers ?? [];
  const layout = activeLayout();
  const editable = canEdit();
  $("keyboard").setAttribute("role", layers.length ? "tabpanel" : "group");
  if (layers.length) {
    $("keyboard").setAttribute("aria-labelledby", `layer-tab-${state.layerIndex}`);
    $("keyboard").removeAttribute("aria-label");
  } else {
    $("keyboard").removeAttribute("aria-labelledby");
    $("keyboard").setAttribute("aria-label", "Base layer preview");
  }

  // New layers can only go into empty slots the firmware reserved at build
  // time; say so rather than leave Add and Duplicate silently greyed out.
  const freeSlots = state.keymap?.availableLayers ?? 0;
  const noSlots = "No free layer slots. The keyboard's firmware has to reserve spare layers when it is built.";
  $("add-layer").disabled = !editable || freeSlots === 0;
  $("duplicate-layer").disabled = !editable || freeSlots === 0;
  for (const id of ["add-layer", "duplicate-layer"]) $(id).title = editable && freeSlots === 0 ? noSlots : "";
  $("layer-slots-note").hidden = !editable;
  $("layer-slots-note").textContent = freeSlots === 0 ? noSlots
    : `${freeSlots} free layer slot${freeSlots === 1 ? "" : "s"} for new layers.`;
  $("rename-layer").disabled = !editable;
  $("remove-layer").disabled = !editable || layers.length <= 1;
  $("move-up").disabled = !editable || state.layerIndex === 0;
  $("move-down").disabled = !editable || state.layerIndex >= layers.length - 1;

  layers.forEach((layer, index) => {
    const active = index === state.layerIndex;
    const tab = document.createElement("button");
    tab.type = "button";
    tab.id = `layer-tab-${index}`;
    tab.className = `layer-tab${active ? " active" : ""}`;
    tab.dataset.hue = String(index % 6);
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(active));
    tab.setAttribute("aria-controls", "keyboard");
    tab.tabIndex = active ? 0 : -1;
    if (editable) tab.title = "Double-click or press F2 to rename";
    if (layout?.keys.length) tab.innerHTML = layerPicture(layer, layout);
    tab.append(Object.assign(document.createElement("span"), { textContent: layerLabel(layer, index) }));
    tab.addEventListener("click", () => {
      if (index === state.layerIndex) return;
      state.layerIndex = index;
      state.slot = "tap";
      state.trayForm = false;
      // Held keys were matched against the old layer's bindings.
      state.pressed.clear();
      renderAll();
      $(`layer-tab-${index}`)?.focus();
    });
    tab.addEventListener("keydown", event => {
      const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
      if (!step && !["Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? layers.length - 1
        : (index + step + layers.length) % layers.length;
      $(`layer-tab-${next}`)?.click();
    });

    const item = document.createElement("div");
    item.className = "layer";
    item.setAttribute("role", "presentation");
    item.append(tab);
    if (active && editable) {
      const more = document.createElement("button");
      more.className = "layer-more";
      more.dataset.icon = "\uf141";
      more.title = `Rename, duplicate, move or remove ${layerLabel(layer, index)}`;
      more.setAttribute("aria-label", more.title);
      more.setAttribute("popovertarget", "layer-menu");
      item.append(more);
    }
    host.append(item);
  });
}

function renderLayoutSelect() {
  const select = $("layout");
  select.textContent = "";
  const layouts = state.layouts?.layouts ?? [];
  layouts.forEach((layout, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `${layout.name} (${layout.keys.length})`;
    option.selected = layout === activeLayout();
    select.append(option);
  });
  // One layout is the normal case; a picker with a single entry is just noise.
  const choosable = editorReady() && layouts.length >= 2;
  select.disabled = !choosable || !canEdit();
  select.hidden = !choosable;
}

// Iosevka draws these wider than their cell, which throws them off centre.
const WIDE = /^[\u2190-\u2193\u25bd\u2715]$/;

const UNIT = 0.58; // px per 1/100 key unit, i.e. 58px per 1u key
const MAX_SCALE = 1.5;

// Legend fitting. A label first wraps onto at most two lines at a word break,
// then steps down in size until it sits inside its cap; only a word that is
// too long even at the smallest size is broken and clipped with an ellipsis.
// Sizes are measured on the unscaled layout, so one result holds at any zoom.
const LEGEND_MIN_PX = 7;
const LEGEND_LINES = 2;
const legendFits = new Map();

function fitLegend(el, reserve = 0) {
  const box = el.parentElement;
  el.style.fontSize = "";
  el.classList.remove("clipped");
  if (!box?.clientWidth || el.textContent.length <= 1) return;

  const boxStyle = getComputedStyle(box);
  const width = box.clientWidth - parseFloat(boxStyle.paddingLeft) - parseFloat(boxStyle.paddingRight);
  const height = box.clientHeight - parseFloat(boxStyle.paddingTop) - parseFloat(boxStyle.paddingBottom) - reserve * 2;
  const start = parseFloat(getComputedStyle(el).fontSize);
  const key = `${el.textContent}|${el.className}|${width}|${height}|${start}`;
  const known = legendFits.get(key);
  if (known) {
    if (known.size !== start) el.style.fontSize = `${known.size}px`;
    if (known.clipped) el.classList.add("clipped");
    return;
  }

  const fits = (size) => {
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || size * 1.1;
    return el.scrollWidth <= Math.ceil(width) && el.offsetWidth <= Math.ceil(width)
      && el.offsetHeight <= Math.max(height, lineHeight) + .5
      && el.offsetHeight <= lineHeight * LEGEND_LINES + .5;
  };
  let size = start;
  while (!fits(size) && size > LEGEND_MIN_PX) {
    size = Math.max(LEGEND_MIN_PX, size - .5);
    el.style.fontSize = `${size}px`;
  }
  const clipped = !fits(size);
  if (clipped) el.classList.add("clipped");
  legendFits.set(key, { size, clipped });
}

function fitBoardLegends() {
  for (const main of $("keyboard").querySelectorAll(".key .main")) {
    const cap = main.parentElement;
    // Leave room for the corner legends so a two-line label never runs under them.
    fitLegend(main, cap.querySelector(".sub, .top:not(:empty)") ? 9 : 0);
  }
}
document.fonts?.ready.then(() => { legendFits.clear(); fitBoardLegends(); });

// Corner positions of one key after its own rotation, so rotated thumb keys
// are inside the measured board instead of hanging off the plate.
function keyCorners(key) {
  const corners = [
    [key.x, key.y],
    [key.x + key.width, key.y],
    [key.x + key.width, key.y + key.height],
    [key.x, key.y + key.height],
  ];
  if (!key.r) return corners;

  const angle = (key.r / 100) * (Math.PI / 180);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return corners.map(([x, y]) => {
    const dx = x - key.rx;
    const dy = y - key.ry;
    return [key.rx + dx * cos - dy * sin, key.ry + dx * sin + dy * cos];
  });
}

function boardBounds(keys) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const key of keys) {
    for (const [x, y] of keyCorners(key)) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { minX, minY, width: maxX - minX, height: maxY - minY };
}

// Fit the board when possible. Keep keys large enough to use on small screens;
// the board scrolls rather than shrinking its targets below a usable size.
function fitBoard() {
  const fit = document.querySelector(".board-fit");
  const box = document.querySelector(".case");
  const canvas = document.querySelector(".board-canvas");
  const column = document.querySelector(".stage");
  if (!fit || !box || !box.offsetWidth || !column.clientWidth) return;

  box.style.transform = "none";
  const height = fit.clientHeight - 16;
  const shortestKey = Math.min(...[...$("keyboard").querySelectorAll(".key")].map(key => Math.min(key.offsetWidth, key.offsetHeight)));
  // Touch needs a fingertip; a mouse can hit a smaller cap, which lets a
  // half-screen window keep the whole board visible.
  const minKey = matchMedia("(pointer: coarse)").matches ? 36 : 28;
  const minScale = Number.isFinite(shortestKey) && shortestKey > 0 ? minKey / shortestKey : 0;
  const scale = Math.max(minScale, Math.min(
    MAX_SCALE,
    (fit.clientWidth - 10) / box.offsetWidth,
    height / box.offsetHeight,
  ));
  box.style.transform = `scale(${scale})`;
  canvas.style.width = `${box.offsetWidth * scale + 10}px`;
  canvas.style.height = `${box.offsetHeight * scale + 10}px`;
}

// Never guess the key positions when Studio reports an unknown layout.
function activeLayout() {
  return state.layouts?.layouts[state.layouts.activeLayoutIndex] ?? null;
}

// Combo layer indices are compiled from the file, independent of runtime layers.
function comboLayerEntries() {
  return state.keymapLayerNames.map((layer, index) => ({
    index,
    name: layer.name || layer.nodeName || `Layer ${index}`,
  }));
}

// Live editing uses the board's layout; Corne combos use the source layout.
function resolveBoard() {
  const rpcLayout = activeLayout();
  const rpcLayer = state.keymap?.layers[state.layerIndex];
  if (state.panel === "combos") {
    return { layout: staticEyelashLayout(), rpcLayer: null, staticOnly: true };
  }
  if (rpcLayout?.keys.length && rpcLayer) {
    return { layout: rpcLayout, rpcLayer, staticOnly: false };
  }
  return { layout: null, rpcLayer: null, staticOnly: true };
}

// Why a connected keyboard cannot be edited right now, or null when there is
// nothing to explain.
function boardGapText() {
  if (!client.connected || state.loadingKeymap || state.locked) return null;
  if (state.layouts?.layouts.length && !activeLayout()) {
    return ["Unknown layout", "The selected layout is missing from the keyboard’s layout list."];
  }
  if (!activeLayout()?.keys?.length) {
    return ["No layout found", "Studio needs a physical layout from the keyboard’s firmware."];
  }
  if (!state.keymap?.layers?.length) {
    return ["No layers found", "The keyboard sent a layout without any keymap layers."];
  }
  if (!hasCompleteBindings(activeLayout(), state.keymap)) {
    return ["Incomplete keymap", "A layer has fewer bindings than the active layout has keys."];
  }
  return null;
}

function renderKeyboard() {
  const host = $("keyboard");
  host.textContent = "";
  const board = resolveBoard();
  const layout = board.layout;
  const layer = board.rpcLayer;
  const staticLabels = board.staticOnly;
  const pickingCombo = state.panel === "combos" && Boolean(state.comboDraft);
  const editable = canEdit() && !staticLabels;
  const showCombosOnBoard = state.panel === "combos";

  // The typing test matches HID usages against live bindings, so it has
  // nothing to work with on the static board.
  $("typing-toggle").disabled = !editable;
  $("typing-toggle").title = !editable
    ? "Connect the editor to test your keys"
    : "Press keys to see where they register. Keystrokes are captured while the test is active.";
  if (!editable && state.typing) setTyping(false);

  document.querySelector(".board-canvas").hidden = !layout;
  if (!layout) return;

  // Static keys only do something while a combo is picking positions.
  host.classList.toggle("inert", !editable && !pickingCombo);

  const bounds = boardBounds(layout.keys);

  layout.keys.forEach((key, position) => {
    const el = document.createElement("button");
    el.type = "button";
    const selected = state.panel === "keymap" && position === state.keyPosition;
    el.className = `key${selected ? " selected" : ""}`;
    el.dataset.position = String(position);
    el.style.left = `${(key.x - bounds.minX) * UNIT}px`;
    el.style.top = `${(key.y - bounds.minY) * UNIT}px`;
    el.style.width = `${key.width * UNIT}px`;
    el.style.height = `${key.height * UNIT}px`;
    el.innerHTML = keycapArt(key.width, key.height);
    if (key.r) {
      el.style.transformOrigin = `${(key.rx - key.x) * UNIT}px ${(key.ry - key.y) * UNIT}px`;
      el.style.transform = `rotate(${key.r / 100}deg)`;
    }

    const comboRole = showCombosOnBoard ? comboRoleFor(position) : null;
    if (comboRole) el.classList.add(comboRole);
    if (state.pressed.has(position)) el.classList.add("pressed");
    const draftOrder = pickingCombo ? state.comboDraft.keyPositions.indexOf(position) : -1;
    if (draftOrder >= 0) {
      const order = document.createElement("span");
      order.className = "combo-order";
      order.textContent = String(draftOrder + 1);
      el.append(order);
    }

    const changed = layer && state.panel === "keymap" && state.changed.has(`${layer.id}:${position}`);
    if (changed) el.classList.add("changed");
    const binding = layer?.bindings?.[position];
    const label = staticLabels || !binding
      ? {
        main: positionLabel(position),
        sub: "",
        ...positionKind(position),
        dim: false,
        title: `position ${position} · ${positionLabel(position)}`,
      }
      : bindingLabel(binding);
    if (label.dim) el.classList.add("dim");
    // Color role from the 734 palette; a layer key takes its layer's hue.
    if (label.kind && label.kind !== "plain") el.dataset.kind = label.kind;
    if (label.layer != null) el.dataset.hue = String(label.layer % 6);

    // Stacked legend: shifted symbol above, the key itself below, the way a
    // physical keycap is printed.
    const top = document.createElement("span");
    top.className = "top";
    top.textContent = label.top ?? "";
    el.append(top);

    const main = document.createElement("span");
    main.className = "main";
    main.textContent = label.main;
    if (WIDE.test(label.main)) main.classList.add("wide");
    if (label.main.length > 4) main.classList.add("long");
    else if (label.main.length > 2) main.classList.add("medium");
    el.append(main);

    if (label.sub) {
      const sub = document.createElement("span");
      sub.className = "sub";
      sub.textContent = label.sub;
      el.append(sub);
    }
    el.title = `${label.title} · key ${position}${changed ? " · not saved" : ""}`;
    el.setAttribute("aria-label", `Key ${position}: ${label.title}${changed ? ", not saved" : ""}`);
    el.setAttribute("aria-pressed", String(pickingCombo ? draftOrder >= 0 : selected));
    el.disabled = !editable && !pickingCombo;
    el.tabIndex = position === (state.keyPosition ?? 0) ? 0 : -1;
    el.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      let target = event.key === "Home" ? 0 : event.key === "End" ? layout.keys.length - 1
        : event.key === "ArrowLeft" ? Math.max(0, position - 1) : Math.min(layout.keys.length - 1, position + 1);
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        const direction = event.key === "ArrowDown" ? 1 : -1;
        const candidates = layout.keys.map((other, index) => ({index, dx: Math.abs(other.x - key.x), dy: (other.y - key.y) * direction}))
          .filter(other => other.dy > 45).sort((a, b) => (a.dx + a.dy * 1.5) - (b.dx + b.dy * 1.5));
        target = candidates[0]?.index ?? position;
      }
      for (const button of host.querySelectorAll(".key")) button.tabIndex = -1;
      const next = host.querySelector(`[data-position="${target}"]`);
      next.tabIndex = 0;
      next.focus();
    });

    el.addEventListener("click", (event) => {
      // While a combo is being edited, the board picks its key positions
      // instead of selecting a key to rebind.
      if (pickingCombo) {
        toggleDraftPosition(position);
        host.querySelector(`[data-position="${position}"]`)?.focus({preventScroll:true});
        return;
      }
      // The board glides up as the tray opens, so the second half of a
      // double-click would land on some other key.
      if (!editable || event.detail > 1) return;
      selectKey(position);
      host.querySelector(`[data-position="${position}"]`)?.focus({preventScroll:true});
    });

    host.append(el);
  });

  host.style.width = `${bounds.width * UNIT}px`;
  host.style.height = `${bounds.height * UNIT}px`;
  fitBoardLegends();
  $("board-instruction").textContent = pickingCombo ? "Select two or more keys. Click a selected key to remove it."
    : state.panel === "combos" ? "Select a combo to highlight its keys."
    : "Pick a key to change it.";
  fitBoard();
}

window.addEventListener("resize", fitBoard);

// Builds one parameter control. Returns null when the slot takes no value.
function paramControl(descs, current, labelText) {
  if (!descs.length) return null;

  const wrap = document.createElement("div");
  wrap.className = "field";
  const label = document.createElement("label");
  label.textContent = labelText;
  wrap.append(label);

  if (slotHas(descs, "hidUsage")) {
    const usage = descs.find((d) => d.type === "hidUsage").value;
    const groups = usageGroups(usage.keyboardMax || 0xffff, usage.consumerMax || 0xffff);
    const { mods: initialMods, page, id } = decodeKeycode(current);

    // One-click bases for the keys people reach for most: plain modifiers.
    const quickDetails = document.createElement("details");
    quickDetails.className = "modifier-shortcuts";
    const quickSummary = document.createElement("summary");
    quickSummary.textContent = "Use a modifier as the key";
    quickDetails.append(quickSummary);
    const quick = document.createElement("div");
    quick.className = "quick-mods";
    quickDetails.append(quick);
    wrap.append(quickDetails);

    const filter = document.createElement("input");
    filter.type = "search";
    filter.placeholder = "Search keys\u2026 media, volume, arrow";
    filter.className = "filter";
    filter.setAttribute("aria-label", `Search ${labelText.toLowerCase()}`);
    wrap.append(filter);

    const select = document.createElement("select");
    select.size = 8;
    select.setAttribute("aria-label", `Choose ${labelText.toLowerCase()}`);
    wrap.append(select);

    const populate = (needle) => {
      // Every word must match somewhere in the option's search text, so
      // "vol up" narrows instead of widening, and "media" matches a whole group.
      const terms = needle.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matches = (o) => {
        const hay = o.search ?? o.name.toLowerCase();
        return terms.every((t) => hay.includes(t));
      };
      const chosen = select.value;
      select.textContent = "";
      let shown = 0;
      for (const group of groups) {
        const options = terms.length ? group.options.filter(matches) : group.options;
        if (!options.length) continue;
        const optgroup = document.createElement("optgroup");
        optgroup.label = group.name;
        for (const opt of options) {
          const option = document.createElement("option");
          option.value = String(opt.value);
          option.textContent = FRIENDLY_KEYS[opt.name] ? `${FRIENDLY_KEYS[opt.name]} · ${opt.name}` : opt.label ?? opt.name;
          optgroup.append(option);
        }
        select.append(optgroup);
        shown += options.length;
      }
      if (!shown) {
        const option = document.createElement("option");
        option.disabled = true;
        option.textContent = "no keys match, try a shorter word";
        select.append(option);
      }
      // Keep the current selection when it survives the filter.
      if (chosen && select.querySelector(`option[value="${chosen}"]`)) select.value = chosen;
    };

    populate("");
    // LSFT(GRAVE) is its own entry (TILDE); select it rather than GRAVE + a ticked LSFT.
    const shiftedEntry = String(encodeKeycode(page, id, initialMods & SHIFTED_ENTRY_MODS));
    const hasShiftedEntry = (initialMods & SHIFTED_ENTRY_MODS) !== 0
      && select.querySelector(`option[value="${shiftedEntry}"]`) !== null;
    select.value = hasShiftedEntry ? shiftedEntry : String(encodeKeycode(page, id));
    if (!select.value) select.value = "0";
    const boxMods = hasShiftedEntry ? initialMods & ~SHIFTED_ENTRY_MODS : initialMods;

    for (const [name, usageId] of MODIFIER_KEYS) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = name;
      button.addEventListener("click", () => {
        filter.value = "";
        populate("");
        select.value = String(encodeKeycode(PAGE_KEYBOARD, usageId));
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      quick.append(button);
    }

    const modsField = document.createElement("details");
    modsField.className = "field mods-field";
    const modsLabel = document.createElement("summary");
    modsLabel.textContent = "Add shortcut modifiers";
    modsField.append(modsLabel);
    modsField.open = Boolean(boxMods);
    const modsHelp = document.createElement("p");
    modsHelp.className = "small-help";
    modsHelp.textContent = "Hold these modifiers with the chosen key. For example, Ctrl + C copies.";
    modsField.append(modsHelp);

    const modsBox = document.createElement("div");
    modsBox.className = "mods";
    const boxes = MODIFIERS.map(([name, bit]) => {
      const holder = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = Boolean(boxMods & bit);
      const friendly = name.replace("LCTL", "Left Ctrl").replace("RCTL", "Right Ctrl").replace("LSFT", "Left Shift").replace("RSFT", "Right Shift").replace("LALT", "Left Alt").replace("RALT", "Right Alt").replace("LGUI", "Left Super").replace("RGUI", "Right Super");
      input.setAttribute("aria-label", friendly);
      holder.append(input, document.createTextNode(friendly));
      modsBox.append(holder);
      return [input, bit];
    });
    modsField.append(modsBox);

    const preview = document.createElement("div");
    preview.className = "preview";
    wrap.append(modsField, preview);

    const value = () => {
      // A filtered-out or empty selection must not silently become usage 0,
      // which the firmware rejects as invalid parameters.
      const raw = Number(select.value);
      const base = decodeKeycode(Number.isFinite(raw) ? raw : 0);
      const modBits = boxes.reduce((acc, [input, bit]) => (input.checked ? acc | bit : acc), 0);
      // Shifted-symbol entries carry their own LSFT; the checkboxes add to it.
      return encodeKeycode(base.page, base.id, base.mods | modBits);
    };

    function update() {
      const encoded = value();
      const { mods, id: baseId } = decodeKeycode(encoded);
      preview.textContent = `= ${keycodeName(encoded)}`;
      // Modifier bits with no key underneath send nothing at all.
      const empty = mods !== 0 && baseId === 0;
      preview.classList.toggle("warn", empty);
      if (empty) {
        preview.textContent = "Modifiers alone send nothing. Pick a real key, or choose LCTRL/LSHFT/… above for a plain modifier key.";
      }
    }

    filter.addEventListener("input", () => { populate(filter.value); update(); });
    select.addEventListener("change", update);
    for (const [input] of boxes) input.addEventListener("change", update);
    update();

    // A listbox does not scroll to its own selection; without this the
    // current key sits somewhere below the fold of a 300-entry list.
    const reveal = () => {
      const chosen = select.selectedOptions[0];
      if (!chosen) return;
      const box = select.getBoundingClientRect();
      const row = chosen.getBoundingClientRect();
      select.scrollTop += row.top - box.top - (box.height - row.height) / 2;
    };

    return { element: wrap, getValue: value, reveal };
  }

  if (slotHas(descs, "layerId")) {
    const select = document.createElement("select");
    select.setAttribute("aria-label", labelText);
    (state.keymap?.layers ?? []).forEach((layer, index) => {
      const option = document.createElement("option");
      option.value = String(layer.id);
      option.textContent = `${index}: ${layer.name || "unnamed"}`;
      option.selected = layer.id === current;
      select.append(option);
    });
    wrap.append(select);
    return { element: wrap, getValue: () => Number(select.value) };
  }

  const range = descs.find((d) => d.type === "range");
  if (range) {
    const input = document.createElement("input");
    input.type = "number";
    input.setAttribute("aria-label", labelText);
    input.min = String(range.value.min);
    input.max = String(range.value.max);
    input.value = String(current);
    wrap.append(input);
    return { element: wrap, getValue: () => Number(input.value) };
  }

  const constants = descs.filter((d) => d.type === "constant");
  if (constants.length) {
    const select = document.createElement("select");
    select.setAttribute("aria-label", labelText);
    for (const desc of constants) {
      const option = document.createElement("option");
      option.value = String(desc.value);
      option.textContent = desc.name || String(desc.value);
      option.selected = desc.value === current;
      select.append(option);
    }
    wrap.append(select);
    return { element: wrap, getValue: () => Number(select.value) };
  }

  return null; // nil-only slot
}

// --- the tray -------------------------------------------------------------
//
// Picking a key opens the tray: a standard keyboard to choose from, with
// layers, media and the rest beside it. A choice is live at once, and the tray
// moves on to the next key.

const selectedBinding = () => state.keymap?.layers[state.layerIndex]?.bindings[state.keyPosition]
  ?? { behaviorId: 0, param1: 0, param2: 0 };

// Null closes the tray.
function selectKey(position) {
  const board = document.querySelector(".case");
  const before = board.getBoundingClientRect().top;
  Object.assign(state, { keyPosition: position, slot: "tap", withMods: 0, trayForm: false });
  renderTray();
  renderKeyboard(); // and fits the board to the room the tray leaves it
  const moved = before - board.getBoundingClientRect().top;
  if (moved && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    board.animate([{ translate: `0 ${moved}px` }, { translate: "0 0" }], { duration: 160, easing: "ease-out" });
  }
}

function deselectKey() {
  if (state.keyPosition === null) return;
  const key = `[data-position="${state.keyPosition}"]`;
  const focused = $("tray").contains(document.activeElement);
  selectKey(null);
  if (focused) $("keyboard").querySelector(key)?.focus({ preventScroll: true });
}

// --- choosing ---

// Sets the selected key and moves on to the next, so a run of keys can be set
// without going back to the board. applyBinding() has changed the key before the
// selection moves, and moving it redraws the board.
function choose(binding) {
  if (!canEdit() || state.keyPosition === null) return;
  if (!binding) {
    notify({ kind: "warn", title: "Not on this keyboard", message: "Its firmware was built without an action for that." });
    return;
  }
  applyBinding(binding);
  const { bindings } = state.keymap.layers[state.layerIndex];
  const next = bindings.slice(0, activeLayout().keys.length).findIndex((other, i) => i > state.keyPosition && bindingLabel(other).title !== "None");
  selectKey(next < 0 ? null : next);
}

function pickUsage(usage) {
  const { page, id, mods } = decodeKeycode(usage);
  const key = encodeKeycode(page, id, mods | state.withMods);
  choose(state.slot === "hold"
    ? withHold(selectedBinding(), { usage: key }, state.behaviors)
    : withTap(selectedBinding(), key, state.behaviors));
}

const pickLayer = (layer) => choose(state.slot === "hold"
  ? withHold(selectedBinding(), { layer }, state.behaviors)
  : layerKey(layer, state.behaviors));

// --- what there is to choose ---

const MEDIA_KEYS = [0xea, 0xe9, 0xe2, 0xb6, 0xcd, 0xb5, 0x70, 0x6f].map((id) => encodeKeycode(PAGE_CONSUMER, id));

// The few actions worth a button of their own; Find has every other one.
const QUICK_ACTIONS = [
  [/^bluetooth select profile ([0-2])$/i, "bt $1"],
  [/^output selection toggle outputs$/i, "usb / bt"],
  [/^(rgb )?underglow toggle on\/off$/i, "lights"],
  [/^reset$/i, "reset"],
];

// The pick being dragged to a key, while one is.
let dragged = null;

function pickButton(label, pick, { title = label, kind = "", hue } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pick";
  button.textContent = label;
  button.title = title;
  if (kind && kind !== "plain") button.dataset.kind = kind;
  if (hue !== undefined) button.dataset.hue = String(hue);
  button.addEventListener("click", pick);
  button.draggable = true;
  button.addEventListener("dragstart", (event) => {
    dragged = pick;
    event.dataTransfer.setData("text/plain", title);
    event.dataTransfer.effectAllowed = "copy";
  });
  button.addEventListener("dragend", () => { dragged = null; });
  return button;
}

// What the tray offers comes from the keyboard, so it is drawn once per keymap.
function renderPicks() {
  const keyButton = (usage) => {
    const button = pickButton(keyGlyph(usage), () => pickUsage(usage), { title: friendlyKey(usage), kind: bindingKind("Key Press", usage) });
    button.dataset.usage = String(usage);
    return button;
  };
  // Only for tapping: none of these can be what a key does when held.
  const tapOnly = (button) => { button.dataset.tapOnly = ""; return button; };

  $("tray-keys").replaceChildren(...TRAY_KEYS.map(({ usage, x, y, w }) => {
    const button = keyButton(usage);
    button.textContent = button.textContent.replace(/^R /, "");
    const { length } = button.textContent;
    button.style.cssText = `--x:${x};--y:${y};--w:${w};--size:${length < 2 ? .44 : length < 4 ? .35 : .32}`;
    if (WIDE.test(button.textContent)) button.classList.add("wide");
    button.insertAdjacentHTML("afterbegin", keycapArt(w * 100, 100));
    return button;
  }));

  const layers = state.keymap?.layers ?? [];
  const actions = simpleActions(state.behaviors, layers);
  const action = (pattern, label) => actions.filter((a) => pattern.test(a.label)).map((a) => tapOnly(
    pickButton(a.label.replace(pattern, label), () => choose(a.binding), { title: a.label, kind: bindingKind(a.label) })));

  const nothing = pickButton("nothing", () => choose(state.slot === "hold"
    ? withHold(selectedBinding(), null, state.behaviors)
    : actions.find((a) => a.label === "None")?.binding), { title: "Do nothing" });

  const groups = {
    Layers: layers.map((layer, index) => {
      const label = layerLabel(layer, index);
      const button = pickButton(label, () => pickLayer(layer.id), { title: `${label} layer, while held`, kind: "layer", hue: index % 6 });
      button.dataset.layer = String(layer.id);
      return button;
    }),
    Media: MEDIA_KEYS.map(keyButton),
    Device: QUICK_ACTIONS.flatMap(([pattern, label]) => action(pattern, label)),
    Other: [...action(/^transparent$/i, "pass through"), nothing],
  };
  $("tray-more").replaceChildren(...Object.entries(groups).filter(([, picks]) => picks.length).map(([name, picks]) => {
    const group = document.createElement("div");
    group.className = "action-group";
    group.setAttribute("role", "group");

    const label = document.createElement("span");
    label.className = "action-label";
    label.id = `actions-${name.toLowerCase()}`;
    label.textContent = name;
    group.setAttribute("aria-labelledby", label.id);

    const choices = document.createElement("div");
    choices.className = "action-choices";
    choices.append(...picks);
    group.append(label, choices);
    return group;
  }));
}

// Shows the tray for the selected key, or puts it away.
function renderTray() {
  const keymap = state.panel === "keymap";
  const open = editorReady() && keymap && !state.typing && state.keyPosition !== null;
  $("tray").hidden = !open;
  $("tray").inert = !canEdit();
  $("board-instruction").hidden = keymap ? open || state.typing || !editorReady() : state.panel !== "combos";
  if (!open) {
    showTrayActions(false);
    return;
  }

  const binding = selectedBinding();
  const { tap, hold, fixed } = splitBinding(binding, state.behaviors);
  if (fixed) state.slot = "tap";
  const layer = hold?.layer === undefined ? null : state.keymap.layers[layerIndexOf(hold.layer)];
  const { title } = bindingLabel(binding);
  const halves = {
    tap: tap !== null ? friendlyKey(tap) : hold || title === "None" ? "nothing" : title === "Transparent" ? "pass through" : title,
    hold: !hold ? "nothing extra" : hold.layer === undefined ? friendlyKey(hold.usage) : `${layerLabel(layer, hold.layer)} layer`,
  };
  for (const [slot, does] of Object.entries(halves)) {
    const button = $(`slot-${slot}`);
    button.querySelector("b").textContent = does;
    button.setAttribute("aria-pressed", String(state.slot === slot));
  }
  $("slot-hold").disabled = fixed;
  $("slot-hold").title = fixed ? "Only a key that types can also do something when held." : "";

  for (const button of $("tray-mods").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String((state.withMods & Number(button.dataset.mod)) !== 0));
  }
  const holding = state.slot === "hold";
  const usage = String(holding ? hold?.usage : tap);
  for (const button of $("tray-picks").querySelectorAll(".pick")) {
    const now = button.dataset.usage === usage || (button.dataset.layer !== undefined && button.dataset.layer === String(hold?.layer));
    button.classList.toggle("now", now);
    button.disabled = holding && "tapOnly" in button.dataset;
    button.tabIndex = -1;
  }
  // Each group remains reachable by Tab even when only one is visible.
  for (const group of [$("tray-keys"), $("tray-more")]) {
    const stop = group.querySelector(".pick:enabled:focus") ?? group.querySelector(".pick:enabled.now")
      ?? group.querySelector(".pick:enabled");
    if (stop) stop.tabIndex = 0;
  }

  $("tray-picks").hidden = state.trayForm;
  $("tray-view").disabled = state.trayForm;
  const advanced = $("tray-advanced");
  advanced.textContent = state.trayForm ? "Go back" : "More";
  advanced.setAttribute("aria-expanded", String(state.trayForm));
  advanced.disabled = holding && !state.trayForm;
  advanced.title = advanced.disabled ? "Select Tap to edit the full binding."
    : state.trayForm ? "Back to key choices" : "Show all keyboard actions and their settings";
  $("tray-form").hidden = !state.trayForm;
  $("tray-form").textContent = "";
  if (state.trayForm) renderTrayForm(binding);
}

// Every action this keyboard has, with whatever values it takes.
function renderTrayForm(binding) {
  const host = $("tray-form");
  const behaviorField = document.createElement("div");
  behaviorField.className = "field";
  behaviorField.innerHTML = '<label for="behavior-type">New action</label>';
  const behaviorSelect = document.createElement("select");
  behaviorSelect.id = "behavior-type";
  const sorted = [...state.behaviors.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  for (const behavior of sorted) {
    const option = document.createElement("option");
    option.value = String(behavior.id);
    option.textContent = behavior.displayName;
    option.selected = behavior.id === binding.behaviorId;
    behaviorSelect.append(option);
  }
  behaviorField.append(behaviorSelect);
  const behaviorHelp = document.createElement("p");
  behaviorHelp.className = "small-help behavior-help";
  behaviorField.append(behaviorHelp);

  const paramsHost = document.createElement("div");
  let controls = [];

  const renderParams = () => {
    paramsHost.textContent = "";
    const behavior = state.behaviors.get(Number(behaviorSelect.value));
    behaviorHelp.textContent = BEHAVIOR_HELP.get(behavior?.displayName?.toLowerCase())
      ?? "Choose the values for this action. Custom actions come from your keyboard’s firmware.";
    const [p1, p2] = paramSlots(behavior);
    const sameBehavior = behavior?.id === binding.behaviorId;
    controls = [
      paramControl(p1, sameBehavior ? binding.param1 : 0, p1[0]?.name || "Parameter 1"),
      paramControl(p2, sameBehavior ? binding.param2 : 0, p2[0]?.name || "Parameter 2"),
    ];
    for (const control of controls) {
      if (!control) continue;
      paramsHost.append(control.element);
      control.reveal?.();
    }
  };

  const actions = document.createElement("div");
  actions.className = "form-actions";
  const apply = Object.assign(document.createElement("button"), { className: "primary", textContent: "Apply" });
  const back = Object.assign(document.createElement("button"), { textContent: "Back to keys" });
  const draftBinding = () => ({
    behaviorId: Number(behaviorSelect.value),
    param1: controls[0]?.getValue() ?? 0,
    param2: controls[1]?.getValue() ?? 0,
  });
  const updateApply = () => {
    const next = draftBinding();
    const [p1] = paramSlots(state.behaviors.get(next.behaviorId));
    const missingKey = slotHas(p1, "hidUsage") && (next.param1 & 0xffff) === 0;
    apply.disabled = behaviorSelect.value === "" || sameBinding(next, binding) || missingKey;
  };
  behaviorSelect.addEventListener("change", () => { renderParams(); updateApply(); });
  paramsHost.addEventListener("input", updateApply);
  paramsHost.addEventListener("change", updateApply);
  apply.addEventListener("click", () => choose(draftBinding()));
  back.addEventListener("click", () => showTrayForm(false));
  actions.append(apply, back);
  host.append(behaviorField, paramsHost, actions);
  renderParams();
  updateApply();
}

// --- its controls ---

function showTrayForm(show) {
  state.trayForm = show;
  renderTray();
  const advanced = $("tray-advanced");
  const target = show ? $("behavior-type") : advanced.disabled ? $("slot-hold") : advanced;
  target?.focus({ preventScroll: true });
}

for (const slot of ["tap", "hold"]) {
  $(`slot-${slot}`).addEventListener("click", () => { state.slot = slot; renderTray(); });
}
$("tray-advanced").addEventListener("click", () => showTrayForm(!state.trayForm));
$("tray-close").addEventListener("click", deselectKey);
function showTrayActions(show) {
  $("tray-picks").classList.toggle("show-actions", show);
  $("tray-view").textContent = show ? "Show keys" : "Show actions";
}
$("tray-view").addEventListener("click", () => {
  showTrayActions(!$("tray-picks").classList.contains("show-actions"));
});

for (const [name, bit] of [["Ctrl", 0x01], ["Shift", 0x02], ["Alt", 0x04], ["Super", 0x08]]) {
  const button = Object.assign(document.createElement("button"), { type: "button", textContent: name });
  button.dataset.mod = String(bit);
  button.addEventListener("click", () => { state.withMods ^= bit; renderTray(); });
  $("tray-mods").append(button);
}

// Arrow keys move to the nearest visible pick in that direction.
$("tray-picks").addEventListener("keydown", (event) => {
  const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key] ?? [];
  if (dx === undefined || !event.target.matches(".pick")) return;
  event.preventDefault();
  const middle = (el) => { const box = el.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; };
  const [x, y] = middle(event.target);
  let best = null;
  for (const pick of $("tray-picks").querySelectorAll(".pick:enabled")) {
    if (!pick.getClientRects().length) continue;
    const [px, py] = middle(pick);
    const ahead = (px - x) * dx + (py - y) * dy;
    const aside = Math.abs((px - x) * dy) + Math.abs((py - y) * dx);
    if (ahead < 4 || pick === event.target) continue;
    const distance = ahead + aside * 3;
    if (!best || distance < best.distance) best = { pick, distance };
  }
  if (!best) return;
  const group = best.pick.closest(".tray-keys, .tray-more");
  const previous = group.querySelector(".pick[tabindex='0']");
  if (previous) previous.tabIndex = -1;
  best.pick.tabIndex = 0;
  best.pick.focus();
});

// Drop a pick from the tray on any key.
const dropKey = (event) => (dragged && event.target.closest?.(".key:enabled")) || null;
$("keyboard").addEventListener("dragover", (event) => {
  const key = dropKey(event);
  if (!key) return;
  event.preventDefault();
  key.classList.add("drop");
});
$("keyboard").addEventListener("dragleave", (event) => dropKey(event)?.classList.remove("drop"));
$("keyboard").addEventListener("drop", (event) => {
  const key = dropKey(event);
  if (!key) return;
  event.preventDefault();
  const pick = dragged;
  const { withMods } = state;
  selectKey(Number(key.dataset.position));
  state.withMods = withMods;
  pick();
});

// --- find ---

let matches = [];
let matchIndex = 0;

// Every word has to match, so "vol up" narrows rather than widens.
function findKeys(text) {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  let limits = {};
  for (const behavior of state.behaviors.values()) {
    limits = paramSlots(behavior)[0].find((desc) => desc.type === "hidUsage")?.value ?? limits;
  }
  const keys = usageGroups(limits.keyboardMax || 0xffff, limits.consumerMax || 0xffff)
    .flatMap((group) => group.options)
    .filter((option) => option.value)
    .map((option) => {
      const label = FRIENDLY_KEYS[option.name] ?? option.label ?? option.name;
      return { label, search: `${option.search} ${label.toLowerCase()}`, pick: () => pickUsage(option.value) };
    });
  // Holding a key can only press another key or turn on a layer.
  const actions = state.slot === "hold" ? [] : simpleActions(state.behaviors, state.keymap.layers)
    .map(({ label, binding }) => ({ label, search: label.toLowerCase(), pick: () => choose(binding) }));
  // Labels that start with what was typed come first, then the plainest ones.
  const rank = ({ label }) => (label.toLowerCase().startsWith(words[0]) ? 0 : 100) + label.length;
  return [...keys, ...actions]
    .filter((match) => words.every((word) => match.search.includes(word)))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 8);
}

function renderFind() {
  const host = $("find-results");
  const typed = $("find-key").value.trim();
  host.textContent = "";
  host.hidden = !typed;
  $("find-key").setAttribute("aria-expanded", String(Boolean(typed)));
  $("find-key").removeAttribute("aria-activedescendant");
  if (typed && !matches.length) {
    host.append(Object.assign(document.createElement("li"), { className: "empty", textContent: "No keys match. Try a shorter word." }));
  }
  matches.forEach((match, index) => {
    const option = document.createElement("li");
    option.id = `find-${index}`;
    option.textContent = match.label;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(index === matchIndex));
    if (index === matchIndex) $("find-key").setAttribute("aria-activedescendant", option.id);
    // Before the box loses focus, which would put the list away.
    option.addEventListener("mousedown", (event) => { event.preventDefault(); takeMatch(match); });
    host.append(option);
  });
  host.children[matchIndex]?.scrollIntoView({ block: "nearest" });
}

function clearFind() {
  $("find-key").value = "";
  matches = [];
  renderFind();
}

function takeMatch(match) {
  clearFind();
  match?.pick();
}

$("find-key").addEventListener("input", (event) => {
  matches = findKeys(event.target.value);
  matchIndex = 0;
  renderFind();
});
$("find-key").addEventListener("blur", clearFind);
$("find-key").addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Enter" && matches.length) takeMatch(matches[matchIndex]);
  else if (event.key === "Escape" && event.target.value) clearFind();
  else if (event.key === "Escape") deselectKey();
  else if (matches.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    event.preventDefault();
    matchIndex = (matchIndex + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
    renderFind();
  }
});

// --- mutations ------------------------------------------------------------

const BINDING_ERRORS = ["ok", "invalid location", "invalid behavior", "invalid parameters"];

// Changes what a key does here, marked for as long as it differs from what is
// saved. The caller redraws the board.
function setBinding(layer, position, binding) {
  const key = `${layer.id}:${position}`;
  const saved = state.changed.get(key) ?? layer.bindings[position];
  if (sameBinding(saved, binding)) state.changed.delete(key);
  else state.changed.set(key, saved);
  layer.bindings[position] = binding;
  const picture = document.querySelector(".layer-tab.active .layer-picture");
  if (picture && layer === state.keymap.layers[state.layerIndex]) picture.outerHTML = layerPicture(layer, activeLayout());
  setDirty(true);
}

function applyBinding(binding) {
  // Captured up front: the selection can move while the request is in flight.
  const layer = state.keymap?.layers[state.layerIndex];
  const position = state.keyPosition;
  if (!canEdit() || !layer || position === null) return;
  const behavior = state.behaviors.get(binding.behaviorId);
  const [p1] = paramSlots(behavior);
  // The firmware rejects usage 0 outright; catch it here so the reason is clear.
  if (slotHas(p1, "hidUsage") && (binding.param1 & 0xffff) === 0) {
    log("pick a key first: a bare modifier or empty selection is not a valid keycode", "error");
    return;
  }
  writeBinding(layer, position, binding);
}

function undoLast() {
  const last = state.history.last;
  if (!last || !canEdit() || state.typing || state.panel !== "keymap") return;
  const { layer, position, before } = last;
  const index = state.keymap.layers.indexOf(layer);
  if (index < 0) return;
  if (index !== state.layerIndex) {
    state.layerIndex = index;
    state.pressed.clear();
    renderLayers();
  }
  writeBinding(layer, position, before, true);
  selectKey(position);
  if (document.activeElement === document.body) {
    $("keyboard").querySelector(`[data-position="${position}"]`)?.focus({ preventScroll: true });
  }
}

$("undo").addEventListener("click", undoLast);

async function writeBinding(layer, position, binding, undo = false) {
  const epoch = client.connectionEpoch;
  const history = state.history;
  if (!history.begin(layer, position, binding, undo)) return;
  setBinding(layer, position, binding);
  try {
    const res = await send("keymap", keymapReq.setLayerBinding(layer.id, position, binding));
    checkEditorSession(epoch);
    if (history !== state.history) return;
    if (res.code !== 0) throw new Error(BINDING_ERRORS[res.code] ?? `code ${res.code}`);
    history.accept();
    log(`key ${position} is now ${bindingLabel(binding).title}`, "ok", { toast: false });
  } catch (err) {
    if (history !== state.history || !client.connected || client.connectionEpoch !== epoch) return;
    log(`Could not confirm the change to key ${position}: ${err.message}`, "error");
    const before = history.reject();
    if (before) {
      setBinding(layer, position, before);
      const focused = document.activeElement?.closest("#keyboard .key")?.dataset.position;
      if (layer === state.keymap.layers[state.layerIndex] && position === state.keyPosition) renderTray();
      renderKeyboard();
      if (focused !== undefined) $("keyboard").querySelector(`[data-position="${focused}"]`)?.focus({ preventScroll: true });
    }
  }
  if (history.busy) return;
  setDirty(state.dirty);
  try {
    await refreshDirty(epoch);
  } catch (err) {
    log(err.message, "error");
  }
}

async function guarded(fn) {
  try {
    await fn();
  } catch (err) {
    log(err.message, "error");
  }
}

// --- combos ---------------------------------------------------------------
//
// Combos are devicetree, not RPC. They are read from and written back to
// config/eyelash_corne.keymap, and only take effect after a rebuild and flash.

// How a key position relates to the combo currently in focus.
function comboRoleFor(position) {
  if (state.panel === "combos" && state.comboDraft) {
    return state.comboDraft.keyPositions.includes(position) ? "combo-member" : null;
  }
  const selected = state.combos[state.comboSelected];
  if (selected?.keyPositions.includes(position)) return "combo-member";

  const onThisLayer = state.combos.some(
    (combo) => comboAppliesToLayer(combo, state.layerIndex) && combo.keyPositions.includes(position),
  );
  return onThisLayer ? "combo-touched" : null;
}

function toggleDraftPosition(position) {
  const draft = state.comboDraft;
  const at = draft.keyPositions.indexOf(position);
  if (at >= 0) draft.keyPositions.splice(at, 1);
  else draft.keyPositions.push(position);
  renderKeyboard();
  renderComboEditor();
}

async function loadCombos() {
  try {
    const data = await api("/api/keymap");
    state.keymapText = data.text;
    state.keymapPath = data.path;
    state.combos = parseCombos(data.text);
    // Indices into the old list mean nothing for the list just read.
    state.comboSelected = null;
    state.comboDraft = null;
    state.comboError = "";
    state.keymapLayerNames = parseKeymapLayerNames(data.text);
    const examples = new Set([...BINDING_EXAMPLES, ...scanLocalBehaviors(data.text)]);
    $("binding-options").replaceChildren(...Array.from(examples, (value) => new Option("", value)));
    log(`Loaded ${state.combos.length} ${state.combos.length === 1 ? "combo" : "combos"} from your keymap file.`);
  } catch (err) {
    state.keymapText = null;
    state.combos = [];
    log(`could not read keymap for combos: ${err.message}`, "error");
  }
  refreshComboViews();
}

// Returns false, having said why, when the file could not be written.
async function saveCombos() {
  if (state.keymapText === null) {
    log("keymap file was never loaded; refusing to write", "error");
    return false;
  }
  try {
    // Only the combos node is ours. Start from the file as it is on disk now,
    // so edits made in an editor since this page loaded are not written over.
    const disk = await api("/api/keymap");
    const text = writeCombos(disk.text, state.combos);
    await api("/api/keymap", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    state.keymapText = text;
  } catch (err) {
    log(`combo save failed: ${err.message}`, "error");
    return false;
  }
  log("combos saved to the keymap file. Open Firmware to build and flash", "ok");
  refreshRepoState();
  return true;
}

function renderCombos() {
  const host = $("combo-list");
  host.textContent = "";
  $("combo-count").textContent = state.keymapText === null ? "" : String(state.combos.length);
  $("combo-new").disabled = state.keymapText === null;

  if (state.keymapText === null) {
    host.innerHTML = '<span class="empty">Keymap file unavailable. Start the page with serve.sh to edit combos.</span>';
    return;
  }
  if (!state.combos.length) {
    host.innerHTML = '<span class="empty">No combos yet. Press Create a combo, then click the keys to chord.</span>';
    return;
  }

  state.combos.forEach((combo, index) => {
    const row = document.createElement("div");
    row.className = "combo-row";
    if (index === state.comboSelected) row.classList.add("active");
    if (!comboAppliesToLayer(combo, state.layerIndex)) row.classList.add("other-layer");

    const name = document.createElement("span");
    name.className = "combo-name";
    name.textContent = combo.name;
    row.append(name);

    const keys = document.createElement("span");
    keys.className = "combo-keys";
    combo.keyPositions.forEach((position, i) => {
      if (i) keys.append(Object.assign(document.createElement("span"), {
        className: "plus", textContent: "+",
      }));
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = positionLabel(position);
      chip.title = `position ${position} (${positionLabel(position)})`;
      keys.append(chip);
    });
    row.append(keys);

    const arrow = document.createElement("span");
    arrow.className = "arrow";
    arrow.textContent = "\u2192";
    row.append(arrow);

    const binding = document.createElement("code");
    binding.className = "combo-binding";
    binding.textContent = combo.bindings;
    row.append(binding);

    const meta = document.createElement("span");
    meta.className = "combo-meta";
    meta.textContent = combo.layers.length
      ? `layers ${combo.layers.join(", ")}`
      : "all layers";
    if (combo.timeoutMs !== null) meta.textContent += ` \u00b7 ${combo.timeoutMs}ms`;
    row.append(meta);

    row.addEventListener("click", () => {
      state.comboSelected = index === state.comboSelected ? null : index;
      state.comboDraft = null;
      state.comboError = "";
      refreshComboViews();
    });

    const edit = document.createElement("button");
    edit.className = "combo-edit";
    edit.textContent = "Edit";
    edit.addEventListener("click", (event) => {
      event.stopPropagation();
      state.comboSelected = index;
      state.comboDraft = { ...combo, keyPositions: [...combo.keyPositions], layers: [...combo.layers] };
      state.comboError = "";
      state.keyPosition = null;
      refreshComboViews();
    });
    row.append(edit);

    const remove = document.createElement("button");
    remove.className = "danger combo-edit";
    remove.textContent = "Delete";
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      deleteCombo(combo);
    });
    row.append(remove);

    host.append(row);
  });
}

function refreshComboViews() {
  renderCombos();
  renderComboEditor();
  renderKeyboard();
  renderTray();
}

// Deletes by identity, not index: the list may have changed while the
// confirmation was open.
async function deleteCombo(combo) {
  const sure = await confirmDialog(
    `Delete combo \u201c${combo.name}\u201d?`,
    "It is removed from the keymap file now. The keyboard keeps it until both halves are flashed with a new build.",
    { confirmLabel: "Delete", danger: true },
  );
  if (!sure || !state.combos.includes(combo)) return;
  const previous = state.combos;
  state.combos = state.combos.filter((c) => c !== combo);
  if (await saveCombos()) {
    state.comboDraft = null;
    state.comboSelected = null;
    state.comboError = "";
  } else {
    state.combos = previous;
  }
  refreshComboViews();
}

function closeComboDraft() {
  if (!state.comboDraft) return;
  const wasNew = state.comboSelected !== null && state.comboSelected >= state.combos.length;
  state.comboDraft = null;
  state.comboError = "";
  if (wasNew) state.comboSelected = null;
  refreshComboViews();
}

// A blank field means "leave the property out"; anything else has to be a
// whole number of milliseconds, or the devicetree will not compile.
function parseMs(value) {
  const trimmed = String(value).trim();
  if (trimmed === "") return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
}

function renderComboEditor() {
  const host = $("combo-editor");
  host.textContent = "";
  const draft = state.comboDraft;
  host.hidden = !draft;
  if (!draft) return;

  const isNew = state.comboSelected === null || state.comboSelected >= state.combos.length;

  const grid = document.createElement("div");
  grid.className = "combo-form";

  const textField = (label, value, onInput, placeholder = "") => {
    const wrap = document.createElement("label");
    wrap.className = "combo-field";
    wrap.append(Object.assign(document.createElement("span"), { textContent: label }));
    const input = document.createElement("input");
    input.value = value ?? "";
    input.placeholder = placeholder;
    input.addEventListener("input", () => onInput(input.value));
    wrap.append(input);
    const explanations = {
      Name: "A unique name, such as jk_escape. Use letters, numbers, underscores, or hyphens.",
      Binding: "The action to trigger. For example, &kp ESCAPE sends Escape.",
      "Timeout (ms)": "How close together the key presses must be. Start with 50 milliseconds.",
      "Require prior idle (ms)": "Only trigger after this much time without typing. Leave blank to turn this off.",
    };
    if (explanations[label]) wrap.append(Object.assign(document.createElement("small"), {className: "small-help", textContent: explanations[label]}));
    return wrap;
  };

  grid.append(textField("Name", draft.name, (v) => { draft.name = v.trim().replace(/\s+/g, "_"); }, "jk_esc"));
  const bindingField = textField("Binding", draft.bindings, (v) => { draft.bindings = v.trim(); }, "&kp ESCAPE");
  bindingField.querySelector("input").setAttribute("list", "binding-options");
  grid.append(bindingField);
  const msField = (label, key, placeholder) => {
    const field = textField(label, draft[key] ?? "", (v) => {
      draft[key] = parseMs(v);
      field.classList.toggle("invalid", Number.isNaN(draft[key]));
    }, placeholder);
    field.querySelector("input").inputMode = "numeric";
    field.classList.toggle("invalid", Number.isNaN(draft[key]));
    return field;
  };
  grid.append(msField("Timeout (ms)", "timeoutMs", "50"));
  grid.append(msField("Require prior idle (ms)", "requirePriorIdleMs", "off"));
  host.append(grid);

  // Key positions, picked by clicking the board.
  const positions = document.createElement("div");
  positions.className = "combo-field wide";
  positions.append(Object.assign(document.createElement("span"), {
    textContent: "Keys: click them on the board, or type positions (0\u201347)",
  }));
  const posInput = document.createElement("input");
  posInput.placeholder = "e.g. 23 24";
  posInput.value = draft.keyPositions.join(" ");
  positions.append(posInput);
  const chips = document.createElement("div");
  chips.className = "combo-keys editing";
  const renderChips = () => {
    chips.textContent = "";
    if (!draft.keyPositions.length) {
      chips.append(Object.assign(document.createElement("span"), {
        className: "empty", textContent: "No keys yet. Click two or more on the board above.",
      }));
    }
    draft.keyPositions.forEach((position, i) => {
      if (i) chips.append(Object.assign(document.createElement("span"), { className: "plus", textContent: "+" }));
      const chip = document.createElement("button");
      chip.className = "chip removable";
      chip.textContent = `${positionLabel(position)} (${position})`;
      chip.title = "remove";
      chip.addEventListener("click", () => toggleDraftPosition(position));
      chips.append(chip);
    });
  };
  renderChips();
  // `change` fires as focus leaves the field, often because Save is being
  // clicked. Rebuilding the whole form here would pull that button out from
  // under the click, so only the chips and the board are refreshed.
  posInput.addEventListener("change", () => {
    draft.keyPositions = parseKeyPositions(posInput.value);
    posInput.value = draft.keyPositions.join(" ");
    renderChips();
    renderKeyboard();
  });
  positions.append(chips);
  host.append(positions);

  // Layers: an empty list means every layer, which is how ZMK reads it, so the
  // "All layers" toggle just clears the list rather than ticking every box.
  const layers = document.createElement("div");
  layers.className = "combo-field wide";
  layers.append(Object.assign(document.createElement("span"), { textContent: "Active on layers" }));

  const allLayers = draft.layers.length === 0;
  const allHolder = document.createElement("label");
  allHolder.className = "pill combo-all-layers";
  const allInput = document.createElement("input");
  allInput.type = "checkbox";
  allInput.checked = allLayers;
  allInput.addEventListener("change", () => {
    // Turning it off has to leave a layer picked, or the combo silently
    // goes back to meaning "all layers" anyway.
    draft.layers = allInput.checked ? [] : [0];
    renderComboEditor();
  });
  allHolder.append(allInput, document.createTextNode("All layers"));

  const layerBoxes = document.createElement("div");
  layerBoxes.className = "combo-layers";
  comboLayerEntries().forEach(({ index, name }) => {
    const holder = document.createElement("label");
    holder.className = "pill";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = draft.layers.includes(index);
    input.disabled = allLayers;
    input.addEventListener("change", () => {
      if (input.checked) draft.layers = [...new Set([...draft.layers, index])].sort((a, b) => a - b);
      else draft.layers = draft.layers.filter((l) => l !== index);
      // Unticking the last layer is the same as "all layers": keep the toggle honest.
      renderComboEditor();
    });
    holder.append(input, document.createTextNode(`${index} ${name}`.trim()));
    layerBoxes.append(holder);
  });
  layerBoxes.append(allHolder);
  layers.append(layerBoxes);
  layers.append(Object.assign(document.createElement("p"), {className: "small-help", textContent: "Choose where this combo works. All layers makes it available everywhere."}));
  host.append(layers);

  const actions = document.createElement("div");
  actions.className = "combo-actions";

  // Problems show up right here, next to the button that was pressed.
  if (state.comboError) {
    const error = document.createElement("div");
    error.className = "form-error";
    error.setAttribute("role", "alert");
    error.textContent = state.comboError;
    host.append(error);
  }

  const fail = (message) => {
    state.comboError = message;
    renderComboEditor();
  };

  const save = document.createElement("button");
  save.className = "primary";
  save.textContent = isNew ? "Create combo" : "Save combo";
  save.addEventListener("click", async () => {
    if (!draft.name) return fail("Give the combo a name, like jk_esc.");
    if (!/^[A-Za-z_][\w-]*$/.test(draft.name)) {
      return fail("Names start with a letter and use only letters, digits, _ and -.");
    }
    draft.bindings = draft.bindings.trim();
    if (!/^&\S/.test(draft.bindings)) {
      return fail("The binding must look like &kp ESCAPE or &soft_off.");
    }
    if (/[;{}<>]/.test(draft.bindings)) {
      return fail("The binding cannot contain ; { } < or >. Write it as it appears inside the brackets, e.g. &kp ESCAPE.");
    }
    if (draft.keyPositions.length < 2) return fail("A combo needs at least two keys.");
    if (Number.isNaN(draft.timeoutMs) || Number.isNaN(draft.requirePriorIdleMs)) {
      return fail("Timeouts are whole milliseconds, like 50. Leave the field blank to omit it.");
    }

    const clash = state.combos.findIndex((c, i) => c.name === draft.name && i !== state.comboSelected);
    if (clash >= 0) return fail(`Another combo is already named ${draft.name}.`);

    const next = [...state.combos];
    if (isNew) next.push(draft);
    else next[state.comboSelected] = draft;

    save.disabled = true;
    const previous = state.combos;
    state.combos = next;
    if (await saveCombos()) {
      state.comboDraft = null;
      state.comboError = "";
      state.comboSelected = isNew ? next.length - 1 : state.comboSelected;
    } else {
      state.combos = previous;
      state.comboError = "Could not write the keymap file. See the activity log.";
    }
    refreshComboViews();
  });
  actions.append(save);

  const cancel = document.createElement("button");
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", closeComboDraft);
  actions.append(cancel);

  if (!isNew) {
    const remove = document.createElement("button");
    remove.className = "ghost danger";
    remove.textContent = "Delete";
    remove.style.marginLeft = "auto";
    remove.addEventListener("click", () => deleteCombo(state.combos[state.comboSelected]));
    actions.append(remove);
  }

  host.append(actions);
}

// --- panels ---------------------------------------------------------------

const WORKSPACES = ["keymap", "combos", "firmware"];

// What shows where, for this workspace and this connection.
function renderWorkspace() {
  const ready = editorReady();
  const keymap = state.panel === "keymap";
  $("rail").hidden = !ready || !keymap;
  $("connection-guide").hidden = ready || !keymap;
  $("connection-hint").hidden = ready || !keymap;
  $("board-fit").hidden = keymap && !ready;
  $("nav-keymap").hidden = keymap;
}

function showPanel(name) {
  if (!WORKSPACES.includes(name)) return;
  if (name !== "keymap" && !state.corneTools) return;
  if (state.typing && name !== "keymap") setTyping(false);
  state.panel = name;
  document.body.dataset.workspace = name;
  if (name === "firmware") refreshRepoState();
  for (const link of document.querySelectorAll("[data-panel]")) {
    const on = link.dataset.panel === name;
    if (on) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
    const panel = $(`panel-${link.dataset.panel}`);
    if (panel) panel.hidden = !on;
  }
  $("keymap-workspace").hidden = name === "firmware";
  renderKeymapActions();
  renderWorkspace();
  renderTray();
  renderKeyboard();
}

for (const link of document.querySelectorAll("[data-panel]")) {
  link.addEventListener("click", () => {
    showPanel(link.dataset.panel);
    if (link.hidden) $("more").focus(); // "Back to keys" leaves once it has done its job
  });
}
for (const button of document.querySelectorAll("[data-go]")) button.addEventListener("click", () => showPanel(button.dataset.go));

// Menus open beside the button that called them.
for (const menu of document.querySelectorAll(".menu")) {
  menu.addEventListener("beforetoggle", (event) => {
    if (event.newState !== "open") return;
    const { top, right, bottom, left } = document.querySelector(`[popovertarget="${menu.id}"]`).getBoundingClientRect();
    if (menu.id === "keyboard-menu") menu.style.inset = `${bottom + 4}px auto auto ${Math.min(left, Math.max(12, innerWidth - 352))}px`;
    else if (menu.id === "layer-menu") menu.style.inset = `${top}px auto auto ${right + 8}px`;
    else menu.style.inset = `${bottom + 4}px ${innerWidth - right}px auto auto`;
  });
  menu.addEventListener("click", (event) => {
    if (menu.id !== "keyboard-menu" && event.target.closest("button:not(#theme-toggle)")) menu.hidePopover();
  });
}

// --- typing test ----------------------------------------------------------
//
// The keyboard is a HID device, so the browser sees exactly what it sends.
// Matching that against the keymap shows whether a key does what it should.

// Positions on the current layer bound to this HID usage.
function positionsForUsage(usage) {
  const layer = state.keymap?.layers[state.layerIndex];
  if (!layer) return [];
  const positions = [];
  layer.bindings.forEach((binding, position) => {
    const behavior = state.behaviors.get(binding.behaviorId);
    const [p1] = paramSlots(behavior);
    const { tap, hold } = splitBinding(binding, state.behaviors);
    const sends = tap === null && slotHas(p1, "hidUsage") ? [binding.param1] : [tap, hold?.usage];
    if (sends.some((sent) => sent != null && (sent & 0xffff) === usage)) positions.push(position);
  });
  return positions;
}

function renderTypingReadout() {
  const host = $("typing-readout");
  host.textContent = "";

  if (!state.typing) return;
  if (!state.recentKeys.length) {
    host.innerHTML = '<span class="empty">Listening: press keys on the keyboard and they light up on the board.</span>';
    return;
  }

  for (const entry of state.recentKeys) {
    const chip = document.createElement("span");
    chip.className = `typed${entry.positions.length ? "" : " unmatched"}`;
    chip.append(Object.assign(document.createElement("strong"), { textContent: entry.glyph }));
    chip.append(Object.assign(document.createElement("span"), {
      textContent: entry.positions.length
        ? `key ${entry.positions.join(", ")}`
        : "not on this layer",
    }));
    host.append(chip);
  }
}

// Toggle the class in place: a full re-render on every keystroke would
// flicker and re-run the board fit.
function markPressed(position, down) {
  const el = $("keyboard").querySelector(`.key[data-position="${position}"]`);
  el?.classList.toggle("pressed", down);
}

function noteKeyPress(usage) {
  const positions = positionsForUsage(usage);
  state.recentKeys.unshift({ glyph: keyGlyph(encodeKeycode(PAGE_KEYBOARD, usage)), positions });
  state.recentKeys = state.recentKeys.slice(0, 10);
  for (const position of positions) {
    state.pressed.add(position);
    markPressed(position, true);
  }
  renderTypingReadout();
}

function releaseKey(usage) {
  for (const position of positionsForUsage(usage)) {
    state.pressed.delete(position);
    markPressed(position, false);
  }
}

function setTyping(on) {
  state.typing = on;
  renderKeymapActions();
  $("typing-toggle").textContent = on ? "Stop test" : "Test keys";
  $("typing").hidden = !on;
  if (on) selectKey(null);
  else renderTray();
  // Focus left on a button would let Space or Enter re-press it mid-test.
  if (on) document.activeElement?.blur();
  if (!on) {
    for (const position of state.pressed) markPressed(position, false);
    state.pressed.clear();
    state.recentKeys = [];
  }
  renderTypingReadout();
}

$("typing-toggle").addEventListener("click", () => setTyping(!state.typing));
$("typing-stop").addEventListener("click", () => setTyping(false));

window.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.altKey && !event.shiftKey
      && !event.isComposing && !state.typing && state.panel === "keymap" && !$("dialog").open
      && !document.querySelector(":popover-open") && !event.target.closest?.("input, select, textarea, [contenteditable]")) {
    event.preventDefault();
    if (!event.repeat) undoLast();
    return;
  }
  if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing
      && !$("tray").hidden && !$("tray").inert && !$("dialog").open && !document.querySelector(":popover-open")
      && !event.target.closest?.("input, select, textarea, [contenteditable]")) {
    event.preventDefault();
    $("find-key").focus();
    return;
  }
  // Escape closes the tray. Not during the typing test (Escape is a key worth
  // testing), not while a menu is open (it closes that), and not from inside a
  // field, where it already means "clear this".
  if (event.key === "Escape" && !state.typing && !$("dialog").open && !document.querySelector(":popover-open")
      && !event.target.closest?.("input, select, textarea")) {
    if (!state.comboDraft) deselectKey();
    return;
  }
  if (!state.typing) return;
  const usage = usageForEventCode(event.code);
  if (usage === null) return;
  // Swallow the keystroke so the test does not type into the page.
  event.preventDefault();
  if (event.repeat) return;
  noteKeyPress(usage);
});

window.addEventListener("keyup", (event) => {
  if (!state.typing) return;
  const usage = usageForEventCode(event.code);
  if (usage === null) return;
  event.preventDefault();
  releaseKey(usage);
});

// --- apply pipeline -------------------------------------------------------
//
// Combos are compiled into the firmware, so "applying" one means committing
// the keymap, letting CI build it, and flashing the result.

const apply = {
  sha: null,
  mode: null,
  runId: null,
  buildTimer: null,
  bootloaderTimer: null,
  startedAt: 0,
  flashLeftDone: false,
  flashRightDone: false,
  settingsResetLeftDone: false,
  settingsResetRightDone: false,
  settingsResetSkipped: false,
  committing: false,
  buildFailed: false,
  pendingWork: false,
};

// The dot on the Firmware tab: something there needs attention, even while
// another tab is open.
function updateFirmwareBadge() {
  const badge = $("firmware-badge");
  const flashed = apply.flashLeftDone && (apply.mode === "firmware" || apply.flashRightDone);
  let kind = null;
  let title = "";
  if (apply.buildFailed) [kind, title] = ["failed", "Build failed"];
  else if (apply.buildTimer) [kind, title] = ["busy", "Build in progress"];
  else if (apply.runId && !flashed) [kind, title] = ["ready", "Firmware ready to flash"];
  else if (apply.pendingWork) [kind, title] = ["", "Local updates not built yet"];
  badge.hidden = kind === null;
  badge.className = `badge${kind ? ` ${kind}` : ""}`;
  badge.title = title;
  badge.textContent = kind === null ? "" : kind === "busy" ? "…" : kind === "ready" ? "↓" : "!";
  badge.setAttribute("aria-hidden", "true");
  $("nav-firmware").setAttribute("aria-label", title ? `Corne firmware: ${title}` : "Corne firmware");
}

// GitHub's own status strings are not written for people to read.
const BUILD_STATES = {
  queued: "Queued on GitHub Actions…",
  in_progress: "Building firmware…",
  waiting: "Waiting for a runner…",
  requested: "Requested…",
};

function setStep(step, state, detail) {
  const li = document.querySelector(`#panel-firmware li[data-step="${step}"]`);
  if (!li) return;
  li.className = state; // "", "active", "done", "failed"
  if (detail !== undefined) {
    $(`step-${step}-detail`).textContent = detail;
    for (const link of li.querySelectorAll(".step-link")) link.remove();
  }
}

const stepIs = (step, cls) =>
  document.querySelector(`#panel-firmware li[data-step="${step}"]`)?.classList.contains(cls) ?? false;

// Adds (or replaces) the "run 123" link under a step.
function setStepLink(step, href, text) {
  const li = document.querySelector(`#panel-firmware li[data-step="${step}"]`);
  if (!li) return;
  li.querySelector("a.step-link")?.remove();
  const link = document.createElement("a");
  link.className = "step-link";
  link.href = href;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = text;
  $(`step-${step}-detail`).after(link);
}

async function api(path, options) {
  const res = await fetch(path, options);
  let payload = {};
  try {
    payload = await res.json();
  } catch {
    // Non-JSON error pages still need a usable message.
  }
  if (!res.ok) throw new Error(payload.hint ? `${payload.error}. ${payload.hint[0].toUpperCase()}${payload.hint.slice(1)}` : payload.error ?? res.statusText);
  return payload;
}

async function refreshRepoState() {
  if (!state.corneTools) return;
  // A commit in flight owns the step; do not repaint it underneath.
  if (apply.committing) return null;
  try {
    const repo = await api("/api/repo");
    if (apply.committing) return repo;
    const bits = [repo.branch];
    if (repo.keymapDirty) bits.push("keymap modified");
    if (repo.unpushed) bits.push(`${repo.unpushed} unpushed`);
    $("repo-state").textContent = bits.join(" \u00b7 ");
    $("repo-state").title = repo.worktreeDirty
      ? "Other uncommitted files exist; only the keymap is ever committed, and they are not part of any build."
      : "";
    // With nothing to commit, the same button still gets local commits to CI.
    const pushOnly = !repo.keymapDirty && repo.unpushed > 0;
    $("do-commit").disabled = !repo.keymapDirty && !pushOnly;
    $("do-commit").textContent = pushOnly ? "Push" : "Commit & push";
    $("commit-message").hidden = !repo.keymapDirty;
    $("do-use-current").disabled = !repo.head || repo.unpushed > 0 || repo.keymapDirty;
    $("do-use-current").title = repo.keymapDirty
      ? "The keymap has uncommitted changes. Commit them first, or the build will not include them"
      : repo.unpushed > 0
        ? "Push first: GitHub has not seen the current commit"
        : "Skip the commit and use the build of the commit already pushed";
    apply.pendingWork = repo.keymapDirty || repo.unpushed > 0;
    // A finished push stays reported as done; only an idle step tracks the file.
    if (stepIs("commit", "failed")) {
      // Leave the failure on screen until the next attempt replaces it.
    } else if (!apply.sha) {
      setStep("commit", apply.pendingWork ? "active" : "", repo.keymapDirty
        ? "The keymap file has changes that are not committed yet."
        : pushOnly
          ? `${repo.unpushed} local commit(s) not pushed yet. GitHub builds only what is pushed.`
          : "Nothing to commit. Use the latest build to reflash the current firmware.");
    } else if (repo.keymapDirty) {
      setStep("commit", "active", "New keymap edits since that push. Commit again to include them.");
    }
    updateFirmwareBadge();
    return repo;
  } catch (err) {
    $("repo-state").textContent = err.message;
    return null;
  }
}

async function pollBuild() {
  const sha = apply.sha;
  if (!sha) return;
  try {
    const build = await api(`/api/run?sha=${sha}`);
    if (apply.sha !== sha) return; // answer for a build that has been replaced
    if (build.state === "pending") {
      const waited = Math.round((Date.now() - apply.startedAt) / 1000);
      // GitHub normally queues a run within seconds of a push.
      setStep("build", "active", waited < 90
        ? "Waiting for GitHub Actions to pick up the commit\u2026"
        : `Still no build for this commit after ${waited}s. Check that it was pushed and that Actions is enabled for the repository.`);
      return;
    }
    if (build.state !== "completed") {
      const elapsed = Math.round((Date.now() - apply.startedAt) / 1000);
      setStep("build", "active", `${BUILD_STATES[build.state] ?? build.state}, ${elapsed}s elapsed`);
      setStepLink("build", build.url, `run ${build.runId}`);
      return;
    }

    clearInterval(apply.buildTimer);
    apply.buildTimer = null;

    if (build.conclusion === "success") {
      apply.buildFailed = false;
      apply.runId = build.runId;
      const took = Math.round((Date.now() - apply.startedAt) / 1000);
      setStep("build", "done", `Build succeeded in ${took}s.`);
      setStepLink("build", build.url, `run ${build.runId}`);
      if (apply.mode === "firmware") {
        apply.settingsResetSkipped = true;
        $("do-skip-reset").disabled = true;
        setStep("reset-left", "done", "Skipped. Saved settings are preserved.");
        setStep("reset-right", "done", "Skipped.");
        setStep("flash-left", "active", "Plug in the left half and double-tap reset.");
        setStep("flash-right", "", "Optional: flash only if this update changes the right half.");
      } else {
        $("do-skip-reset").disabled = false;
        setStep("reset-left", "active");
        setStep("reset-right", "", "After the left half, reset the right half the same way.");
        setStep("flash-left", "", "Available after settings reset on both halves.");
        setStep("flash-right", "", "Flash after the studio left firmware.");
      }
      watchBootloader();
      log(apply.mode === "firmware"
        ? "firmware built: flash the affected half (left for battery reporting)"
        : "firmware built: settings reset both halves, then flash left and right", "ok");
    } else {
      apply.buildFailed = true;
      setStep("build", "failed", `Build ${build.conclusion}.`);
      setStepLink("build", build.url, "Open the failed run");
      addBuildRetry();
      log(`CI build ${build.conclusion}`, "error");
    }
  } catch (err) {
    if (apply.sha !== sha) return;
    apply.buildFailed = true;
    setStep("build", "failed", err.message);
    addBuildRetry();
    clearInterval(apply.buildTimer);
    apply.buildTimer = null;
  }
  updateFirmwareBadge();
}

// After a failure (or a re-run started on GitHub) the same commit can be
// checked again without committing anything new.
function addBuildRetry() {
  const li = document.querySelector('#panel-firmware li[data-step="build"]');
  li.querySelector(".step-retry")?.remove();
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "link step-link step-retry";
  retry.textContent = "Check again";
  retry.addEventListener("click", () => startBuild(apply.sha, apply.mode));
  li.querySelector(".step-body").append(retry);
}

// The bootloader drive appears only after a double-tap of reset, so poll for it
// rather than making the user tell us when it is ready.
function watchBootloader() {
  if (apply.bootloaderTimer) return;
  apply.bootloaderTimer = setInterval(async () => {
    if (document.hidden) return; // nobody is looking; skip the git and disk checks
    const repo = await api("/api/repo").catch(() => null);
    const mounted = Boolean(repo?.bootloader);
    const ready = mounted && apply.runId;
    const resetsDone = apply.settingsResetSkipped
      || (apply.settingsResetLeftDone && apply.settingsResetRightDone);
    $("do-reset-left").disabled = apply.mode === "firmware" || !ready || apply.settingsResetLeftDone;
    $("do-reset-right").disabled = apply.mode === "firmware" || !ready || apply.settingsResetRightDone;
    $("do-flash-left").disabled = !ready || !resetsDone || apply.flashLeftDone;
    $("do-flash-right").disabled = !ready || !resetsDone || apply.flashRightDone;
    const mountMsg = mounted
      ? `Bootloader at ${repo.bootloader}. Flash the step for whichever half is plugged in.`
      : "Plug in one half over USB, double-tap reset, then flash.";
    // A step that is finished, skipped or showing a failure keeps its own
    // text; the drive hint only belongs on steps still waiting for the user.
    const waiting = (step) => !stepIs(step, "done") && !stepIs(step, "failed");
    const resetPending = apply.mode !== "firmware" && !apply.settingsResetSkipped;
    if (resetPending && !apply.settingsResetLeftDone && waiting("reset-left")) {
      $("step-reset-left-detail").textContent = mountMsg;
    }
    if (resetPending && !apply.settingsResetRightDone && waiting("reset-right")) {
      $("step-reset-right-detail").textContent = mountMsg;
    }
    if (!apply.flashLeftDone && waiting("flash-left")) {
      $("step-flash-left-detail").textContent = resetsDone
        ? mountMsg
        : "Finish settings reset on both halves first.";
    }
    if (waiting("flash-right")) $("step-flash-right-detail").textContent = apply.mode === "firmware"
      ? apply.flashRightDone ? "Right half flashed for this build." : `Optional if the right half changed. ${mountMsg}`
      : apply.flashRightDone
      ? "Right half flashed for this build."
      : resetsDone
        ? `${mountMsg} Combos on N/M/, etc. require flashing the right half.`
        : "Finish settings reset on both halves, or skip to keep saved keybinds.";
  }, 2000);
}

function skipSettingsReset() {
  // Skipping is the safe path (nothing is erased), so it needs no confirmation.
  if (!apply.runId || apply.mode === "firmware") return;
  $("do-skip-reset").disabled = true;
  apply.settingsResetSkipped = true;
  setStep("reset-left", "done", "Skipped. Saved keybinds kept.");
  setStep("reset-right", "done", "Skipped.");
  setStep("flash-left", "active");
  log("skipped settings reset; flash both halves to apply combo changes only");
}

async function flashSettingsResetHalf(half) {
  if (!await confirmDialog(
    `Clear saved settings on the Eyelash Corne ${half} half?`,
    `Connect only the Corne ${half} half in bootloader mode. This clears saved keys and Bluetooth pairings on that half.`,
    { confirmLabel: "Flash settings reset", danger: true },
  )) return;
  const step = half === "left" ? "reset-left" : "reset-right";
  const button = $(`do-reset-${half}`);
  button.disabled = true;
  setStep(step, "active", `Copying settings_reset to the ${half} half…`);
  try {
    const result = await api("/api/flash", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: apply.runId, sha: apply.sha, half, kind: "settings_reset" }),
    });
    setStep(step, "done", `Flashed ${result.flashed}. Settings cleared on boot.${result.note ? ` ${result.note}` : ""}`);
    log(`settings reset on ${half} half (${result.flashed})`, "ok");
    if (half === "left") {
      apply.settingsResetLeftDone = true;
      setStep("reset-right", apply.settingsResetRightDone ? "done" : "active");
    } else {
      apply.settingsResetRightDone = true;
      if (apply.settingsResetLeftDone) {
        setStep("flash-left", "active");
        log("both halves reset: flash studio left, then right, then re-pair Bluetooth if needed");
      }
    }
  } catch (err) {
    setStep(step, "failed", err.message);
    log(err.message, "error");
    button.disabled = false;
  }
}

async function resetSavedKeymapRpc() {
  if (!canEdit() || !isRepoKeyboardActive()) {
    log("connect the Eyelash Corne to reset its saved layer bindings", "error");
    return;
  }
  const epoch = client.connectionEpoch;
  if (!await confirmDialog(
    "Reset the saved keymap?",
    "Every key you changed here goes back to what the firmware was built with. "
    + "Combos and Bluetooth bonds are not touched.",
    { confirmLabel: "Reset keymap", danger: true },
  )) return;
  try {
    checkEditorSession(epoch);
    const res = await send("core", core.resetSettings());
    checkEditorSession(epoch);
    if (res.ok) {
      log("saved keymap settings cleared; keyboard restored to its compiled firmware keymap", "ok");
      await loadAll();
    } else {
      log("reset saved keymap failed on device", "error");
    }
  } catch (err) {
    log(String(err.message ?? err), "error");
  }
}

async function flashFirmwareHalf(half) {
  if (!await confirmDialog(
    `Flash the Eyelash Corne ${half} half?`,
    `Connect only the Eyelash Corne ${half} half in bootloader mode. The drive name cannot identify the keyboard model or half.`,
    { confirmLabel: `Flash ${half}` },
  )) return;
  const step = half === "left" ? "flash-left" : "flash-right";
  const button = $(`do-flash-${half}`);
  button.disabled = true;
  setStep(step, "active", `Downloading firmware and copying to the ${half} half…`);
  try {
    const result = await api("/api/flash", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: apply.runId, sha: apply.sha, half }),
    });
    setStep(step, "done", `Flashed ${result.flashed}.${result.note ? ` ${result.note}` : ""}`);
    log(`flashed ${half} half (${result.flashed})`, "ok");
    if (half === "left") {
      apply.flashLeftDone = true;
      if (apply.mode === "firmware") {
        log("left firmware flashed; reconnect the keyboard to check it");
      } else {
        setStep("flash-right", apply.flashRightDone ? "done" : "active");
      }
    } else {
      apply.flashRightDone = true;
      if (apply.mode === "combo") {
        await loadCombos();
        log("combo list matches keymap file; keyboard should match after both halves are flashed");
      } else {
        log("right firmware flashed");
      }
    }
    updateFirmwareBadge();
  } catch (err) {
    setStep(step, "failed", err.message);
    log(err.message, "error");
    button.disabled = false;
  }
}

function startBuild(sha, mode) {
  apply.sha = sha;
  apply.mode = mode;
  apply.runId = null;
  apply.buildFailed = false;
  apply.flashLeftDone = false;
  apply.flashRightDone = false;
  apply.settingsResetLeftDone = false;
  apply.settingsResetRightDone = false;
  apply.settingsResetSkipped = false;
  apply.startedAt = Date.now();
  document.querySelector("#panel-firmware .step-retry")?.remove();
  setStep("build", "active", "Looking for the GitHub Actions build\u2026");
  // A new build invalidates whatever the later steps said about the old one.
  for (const step of ["reset-left", "reset-right", "flash-left", "flash-right"]) setStep(step, "");
  for (const id of ["do-skip-reset", "do-reset-left", "do-reset-right", "do-flash-left", "do-flash-right"]) {
    $(id).disabled = true;
  }
  clearInterval(apply.buildTimer);
  apply.buildTimer = setInterval(pollBuild, 10000);
  updateFirmwareBadge();
  pollBuild();
}

$("do-commit").addEventListener("click", () => guarded(async () => {
  const button = $("do-commit");
  button.disabled = true;
  apply.committing = true;
  setStep("commit", "active", "Committing and pushing\u2026");
  try {
    const result = await api("/api/commit-push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: $("commit-message").value.trim() }),
    });
    setStep("commit", "done", `Pushed ${result.sha.slice(0, 7)} to ${result.branch}.`);
    log(`pushed ${result.sha.slice(0, 7)} to ${result.branch}`, "ok");
    $("commit-message").value = "";
    startBuild(result.sha, "combo");
  } catch (err) {
    setStep("commit", "failed", err.message);
    log(err.message, "error");
    button.disabled = false;
  } finally {
    apply.committing = false;
  }
  refreshRepoState();
}));

$("do-use-current").addEventListener("click", () => guarded(async () => {
  const repo = await api("/api/repo");
  if (repo.unpushed) {
    throw new Error("Push the current commit before using its build.");
  }
  setStep("commit", "done", `Using pushed commit ${repo.head.slice(0, 7)} on ${repo.branch}.`);
  log(`using firmware build for ${repo.head.slice(0, 7)}`);
  startBuild(repo.head, "firmware");
}));

$("do-skip-reset").addEventListener("click", () => skipSettingsReset());
$("do-reset-left").addEventListener("click", () => guarded(() => flashSettingsResetHalf("left")));
$("do-reset-right").addEventListener("click", () => guarded(() => flashSettingsResetHalf("right")));
$("do-rpc-reset").addEventListener("click", () => guarded(() => resetSavedKeymapRpc()));
$("do-flash-left").addEventListener("click", () => guarded(() => flashFirmwareHalf("left")));
$("do-flash-right").addEventListener("click", () => guarded(() => flashFirmwareHalf("right")));

$("combo-reload").addEventListener("click", () => guarded(async () => {
  await loadCombos();
  log("reloaded combos from disk", "ok");
}));

// --- wiring ---------------------------------------------------------------

const themeToggle = $("theme-toggle");
const systemTheme = matchMedia("(prefers-color-scheme: dark)");

function syncThemeToggle() {
  const theme = document.documentElement.dataset.theme;
  const dark = theme ? theme === "dark" : systemTheme.matches;
  themeToggle.setAttribute("aria-checked", String(dark));
}

themeToggle.addEventListener("click", () => {
  const theme = themeToggle.getAttribute("aria-checked") === "true" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  syncThemeToggle();
  try { localStorage.setItem("keychain.theme", theme); } catch { /* Use this tab's choice. */ }
});
systemTheme.addEventListener("change", syncThemeToggle);
syncThemeToggle();


function setConnectedUi(connected) {
  if (!connected) {
    state.deviceName = "";
    state.studioVerified = false;
    state.locked = false;
    setDirty(false);
  }
  renderBattery(state.bluetooth); // now this keyboard's level
  setDirty(state.dirty);
}

function renderBoardScopeNotes() {
  if (!state.corneTools) return;
  const repoActive = isRepoKeyboardActive();
  const activeName = activeKeyboardName();
  const combosNote = $("combos-board-note");
  if (combosNote) {
    combosNote.hidden = repoActive;
    if (!repoActive) {
      combosNote.querySelector("strong").textContent = `Repo keymap: ${REPO_KEYBOARD_NAME}`;
      combosNote.querySelector("span").textContent = `These combos belong to ${REPO_KEYBOARD_NAME} and live in config/eyelash_corne.keymap. Go back to keys to remap ${activeName}.`;
    }
  }
  const firmwareNote = $("firmware-board-note");
  if (firmwareNote) {
    firmwareNote.hidden = false;
    if (client.connected && !repoActive) {
      firmwareNote.querySelector("strong").textContent = `Repo firmware: ${REPO_KEYBOARD_NAME}`;
      firmwareNote.querySelector("span").textContent = `Builds and flashing here target ${REPO_KEYBOARD_NAME} (nice_nano_v2). Do not flash ${REPO_KEYBOARD_NAME} firmware onto ${activeName}.`;
    } else {
      firmwareNote.querySelector("strong").textContent = "Eyelash Corne only";
      firmwareNote.querySelector("span").textContent = "Connect only the Corne half you intend to flash. A nice!nano bootloader cannot identify the board or half.";
    }
  }
}

let keyboardMenuSignature = "";

function renderKeyboardSwitcher(name) {
  const devices = bluetoothDevices();
  const editing = client.connected;
  const activeKey = deviceKey(activeBluetoothDevice());
  const usb = editing && "serial" in navigator;
  const show = devices.length > 1 || (editing && (usb || devices.some((dev) => deviceKey(dev) !== activeKey)));
  const toggle = $("keyboard-switcher");
  $("keyboard-name").hidden = show;
  $("keyboard-name").textContent = name;
  toggle.parentElement.setAttribute("aria-label", name);
  toggle.hidden = !show;
  toggle.disabled = state.connecting || state.switching || Boolean(client.closing);
  toggle.setAttribute("aria-label", `Switch keyboard: ${name}`);
  $("keyboard-switch-name").textContent = name;
  $("switch-usb").hidden = !usb;
  if (!show) {
    $("keyboard-menu").hidePopover();
    return;
  }
  const options = devices.map((dev) => {
    const label = dev.alias || dev.name;
    const duplicate = devices.some((other) => other !== dev && (other.alias || other.name) === label);
    const suffix = duplicate && dev.address ? ` · ${dev.address.slice(-5)}` : "";
    const key = deviceKey(dev);
    const current = key === activeKey;
    const available = state.bluetooth.state === "on" && state.bluetooth.editorAvailable && isStudioReady(dev);
    const status = current && editing ? " (editing)" : !dev.connected ? " (offline)" : !available ? " (Studio unavailable)" : "";
    return { key, current, disabled: current || (editing && !available), label: label + suffix + status };
  });
  // A battery-only update must leave the open menu and its focused item alone.
  const signature = JSON.stringify(options);
  if (signature !== keyboardMenuSignature) {
    keyboardMenuSignature = signature;
    const list = $("bluetooth-keyboards");
    const focusedKey = document.activeElement?.dataset.keyboardKey;
    const buttons = options.map(({ key, current, disabled, label }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.keyboardKey = key;
      button.textContent = label;
      button.disabled = disabled;
      if (current) button.setAttribute("aria-current", "true");
      return button;
    });
    list.replaceChildren(...buttons);
    if (focusedKey !== undefined) {
      (buttons.find((button) => button.dataset.keyboardKey === focusedKey && !button.disabled)
        ?? buttons.find((button) => !button.disabled) ?? (usb ? $("switch-usb") : toggle)).focus();
    }
  }
}

// Replace the branded preview as soon as Studio returns the board geometry.
let previewKeys;
function renderPreview(layout, progress = 0) {
  const keys = layout?.keys.length ? layout.keys : null;
  const svg = $("connection-preview");
  if (keys !== previewKeys) {
    previewKeys = keys;
    if (!keys) {
      svg.setAttribute("viewBox", "0 0 1200 400");
      svg.innerHTML = keyboardPreview();
      return;
    }
    const { minX, minY, width, height } = boardBounds(keys);
    svg.setAttribute("viewBox", `${minX} ${minY} ${width} ${height}`);
    svg.innerHTML = keys.map(key => {
      const transform = key.r ? `rotate(${key.r / 100} ${key.rx} ${key.ry})` : "";
      return `<g transform="${transform} translate(${key.x} ${key.y})">${keycap(key)}</g>`;
    }).join("");
  }
  if (keys) {
    const count = Math.floor(progress * keys.length);
    for (const [i, key] of Array.from(svg.children).entries()) key.lastElementChild.classList.toggle("read", i < count);
  }
}

function renderGuide(view) {
  for (const [id, text] of [["connection-title", view.title], ["connection-detail", view.detail], ["connection-hint", view.hint]]) {
    if ($(id).textContent !== text) $(id).textContent = text;
  }
  $("retry-keymap").hidden = !view.retry;
  $("guide-disconnect").hidden = !view.retry && !state.locked;
  $("connection-progress").hidden = !state.loadingKeymap || state.locked;
  renderPreview(state.loadingKeymap?.layout ?? activeLayout(), state.loadingKeymap?.progress);
}

function renderDevice() {
  const bluetooth = state.bluetooth;
  const activeDev = activeBluetoothDevice();
  const wireless = Boolean(activeDev?.connected) && bluetooth.state === "on";
  const editing = client.connected;
  const confirmed = editing && state.studioVerified;
  const serialSupported = "serial" in navigator;
  const bluetoothReady = wireless && bluetooth.editorAvailable && isStudioReady(activeDev);
  const chooseConnection = !editing && !state.connecting && !state.switching && !client.closing;
  const failure = state.connectionFailure;
  const view = connectionView({
    transport: editing ? (client.transport === "bluetooth" ? "Bluetooth" : "USB") : null,
    connecting: state.connectingTransport, switching: state.switching, ready: editorReady(),
    locked: state.locked, unlockHint: unlockHint(), loading: state.loadingKeymap, failure,
    reconnecting: state.reconnecting, gap: confirmed ? boardGapText() : null,
    bluetooth, bluetoothReady, device: activeDev, serialSupported,
  });

  renderKeyboardSwitcher(state.connectingTransport === "usb" && !confirmed ? "Keyboard" : activeKeyboardName());
  const badge = $("keyboard-connection");
  badge.dataset.state = confirmed ? "on" : view.status;
  badge.textContent = view.badge;
  if (view.step) renderGuide(view);

  $("connection-options").hidden = !chooseConnection;
  for (const id of ["reload", "disconnect"]) $(id).hidden = !editing;
  $("reload").disabled = !editing || state.connecting || state.changingLayers || state.saving || Boolean(state.loadingKeymap);
  $("disconnect").disabled = !editing || state.connecting;
  $("do-rpc-reset").disabled = !canEdit() || !isRepoKeyboardActive();

  const usb = $("connect");
  usb.disabled = !chooseConnection || !serialSupported;
  usb.classList.toggle("primary", serialSupported && !bluetoothReady);
  const ble = $("connect-bluetooth");
  ble.disabled = !chooseConnection || !bluetoothReady;
  ble.classList.toggle("primary", Boolean(bluetoothReady));

  ble.querySelector("span").textContent = !editing && failure?.transport === "Bluetooth" ? "Retry Bluetooth" : "Bluetooth";
  usb.querySelector("span").textContent = !editing && failure?.transport === "USB" ? "Retry USB" : "USB";
  renderBoardScopeNotes();
  renderWorkspace();
}

// --- battery ----------------------------------------------------------------

// Battery levels come from serve.py over Bluetooth, not the Studio serial
// link, so they show whether or not Studio is connected. See battery.js.
const battery = new BatteryMonitor(renderBattery);

// Why the levels are missing or stale, in words for the tooltip.
const BATTERY_STATES = {
  starting: "Checking this laptop’s Bluetooth connection\u2026",
  searching: "Looking for a keyboard on this laptop\u2026",
  away: "Keyboard disconnected, asleep, or using another Bluetooth profile",
  denied: "Bluetooth access denied. Allow your terminal in System Settings \u203a Privacy & Security \u203a Bluetooth, then restart serve.sh",
  "bluetooth-off": "Bluetooth is turned off on this laptop",
};

function renderBattery(report) {
  const prevDev = activeBluetoothDevice();
  const prevStatus = state.bluetooth.state;
  const prevName = prevDev?.name || "";
  state.bluetooth = report;
  const dev = activeBluetoothDevice();
  if (!client.connected && !state.selectedBluetoothKey && isStudioReady(dev)) state.autoBluetoothKey = deviceKey(dev);
  const status = report.state === "on" && !dev?.connected ? "away" : report.state;
  const name = dev?.name || report.name || "";
  const levels = new Map(Object.entries(dev?.levels ?? {}));
  const power = dev?.power ?? {};
  const updatedAt = dev?.updatedAt ?? report.updatedAt ?? null;
  const reason = dev?.reason || report.reason || "";
  const changed = prevStatus !== status || prevName !== name;

  const isSplit = dev?.split !== false
    && (dev?.split === true || levels.has("left") || levels.has("right") || Object.keys(power).length > 0);

  const el = $("battery");
  el.dataset.state = status;
  const why = BATTERY_STATES[status] || reason || status;
  let sides;
  if (isSplit) {
    // Left first, then right, then anything else a bigger split might report.
    const order = (side) => (side === "left" ? 0 : side === "right" ? 1 : 2);
    sides = [...new Set(["left", "right", ...levels.keys()])].sort((a, b) => order(a) - order(b));
  } else {
    sides = levels.size ? [...levels.keys()] : ["battery"];
  }
  const showPower = isSplit || Object.keys(power).length > 0;
  const known = sides.map((side) => levels.get(side)).filter((level) => level != null);
  const lowest = Math.min(...known);
  el.hidden = !known.length || state.connectingTransport === "usb";
  el.dataset.level = lowest <= 10 ? "critical" : lowest <= 20 ? "low" : "ok";
  el.textContent = `${sides.map((side) => levels.get(side) ?? "--").join(" / ")}%${lowest <= 20 ? " low" : ""}`;
  const summary = sides
    .map((side) => {
      const pct = levels.get(side) == null ? "unavailable" : `${levels.get(side)}%`;
      if (!showPower) return `${side} ${pct}`;
      const pwr = power?.[side]?.usbPowered === true ? "USB powered" : power?.[side]?.usbPowered === false ? "on battery" : "power unknown";
      return `${side} ${pct}, ${pwr}`;
    })
    .join(", ");
  el.title = status === "on"
    ? `${name || "Keyboard"}: ${summary}. Click to refresh.`
    : `${why}. Last seen${updatedAt ? ` at ${new Date(updatedAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}: ${summary}`;
  el.setAttribute("aria-label", `${el.title} Refresh battery levels.`);
  renderDevice();
  if (changed && !client.connected) renderKeyboard();
}

$("battery").addEventListener("click", () => battery.poll());

function selectBluetoothKeyboard(key) {
  state.selectedBluetoothKey = key;
  state.connectionFailure = null;
  state.reconnecting = false;
  renderBattery(state.bluetooth);
  renderKeyboard();
}

function availableBluetoothKeyboard(key) {
  const device = bluetoothDevices().find((entry) => deviceKey(entry) === key);
  if (state.bluetooth.state !== "on" || !state.bluetooth.editorAvailable || !isStudioReady(device)) {
    throw new Error("That keyboard is no longer available over Bluetooth.");
  }
  return device;
}

function checkSwitchIdle() {
  if (state.connecting || client.closing || state.saving || state.changingLayers || state.loadingKeymap || client.pending.size) {
    throw new Error("Wait for the current keyboard operation to finish, then switch.");
  }
}

async function switchEditor(key = null) {
  if (!client.connected || state.switching) return;
  checkSwitchIdle();
  const epoch = client.connectionEpoch;
  const previousName = activeKeyboardName();
  const device = key === null ? null : availableBluetoothKeyboard(key);
  if (device && key === deviceKey(activeBluetoothDevice())) return;
  state.switching = true;
  renderDevice();
  try {
    // The port chooser needs the user's click. Keep the live editor open
    // through the chooser so cancelling leaves the current session intact.
    let port;
    if (!device) {
      try {
        port = await client.chooseSerialPort();
      } catch (err) {
        if (err.name === "NotFoundError") return;
        throw err;
      }
      if (port === client.port) return;
    }
    checkEditorSession(epoch);
    checkSwitchIdle();
    if (state.dirty && !await confirmDialog(
      `Switch from ${previousName}?`,
      `Unsaved edits stay live on ${previousName} until it restarts. Cancel if you want to save them first.`,
      { confirmLabel: "Switch keyboard" },
    )) return;
    checkEditorSession(epoch);
    checkSwitchIdle();
    if (device) availableBluetoothKeyboard(key);

    state.disconnectRequested = true;
    try {
      await client.disconnect();
    } finally {
      state.disconnectRequested = false;
    }
    if (device) selectBluetoothKeyboard(key);
    showPanel("keymap");
    await connectEditor(device ? "bluetooth" : "usb", { device, port });
  } finally {
    state.switching = false;
    renderDevice();
    if (document.activeElement === document.body && !$("keyboard-switcher").hidden) $("keyboard-switcher").focus();
  }
}

$("bluetooth-keyboards").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-keyboard-key]");
  if (!button || button.disabled) return;
  $("keyboard-menu").hidePopover();
  if (client.connected) guarded(() => switchEditor(button.dataset.keyboardKey));
  else selectBluetoothKeyboard(button.dataset.keyboardKey);
});

$("switch-usb").addEventListener("click", () => {
  $("keyboard-menu").hidePopover();
  guarded(() => switchEditor());
});

async function connectEditor(transport, { device, port } = {}) {
  if (state.connecting || client.connected || client.closing) return;
  const dev = transport === "bluetooth" ? (device ?? activeBluetoothDevice()) : null;
  state.connectionFailure = null;
  state.connecting = true;
  state.connectingTransport = transport;
  renderBattery(state.bluetooth);
  const over = transport === "bluetooth" ? "Bluetooth" : "USB";
  let phase = "open";
  let identifiedName = "";
  try {
    if (transport === "bluetooth") {
      const target = dev?.address || dev?.name;
      if (!target) throw new Error("Choose a Bluetooth keyboard to open.");
      try {
        await client.connectBluetooth(target);
      } catch (error) {
        if (!error.handoff) throw error;
        if (!await confirmDialog("Move Bluetooth editing here?",
          "The other tab will disconnect. Any unapplied edits in that tab may be lost.",
          { confirmLabel: "Use this tab" })) return;
        await client.connectBluetooth(target, error.handoff);
      }
    } else {
      await client.connect(undefined, port);
    }
    phase = "handshake";
    const epoch = client.connectionEpoch;
    if (dev) {
      identifiedName = dev.name || "Keyboard";
    } else {
      const { info } = await send("core", core.getDeviceInfo());
      checkEditorSession(epoch);
      identifiedName = info.name;
    }
    const lock = await send("core", core.getLockState());
    checkEditorSession(epoch);
    state.deviceName = identifiedName;
    state.studioVerified = true;
    state.locked = lock.locked;
    renderBattery(state.bluetooth); // now this keyboard's level
    if (lock.locked) {
      log(`${state.deviceName} is locked. ${unlockHint()}`);
    } else {
      phase = "keymap";
      await loadAll();
      log(`connected to ${state.deviceName}`, "ok", { toast: false });
    }
  } catch (err) {
    // Closing the port picker is a decision, not a failure.
    if (err?.name !== "NotFoundError" || phase !== "open") {
      state.connectionFailure = { ...describeStudioFailure(err, over, phase), name: identifiedName };
      log(`${state.connectionFailure.title}: ${err.message}`, "error", { toast: false });
    }
    // Never stay half-connected to something that is not answering.
    // Keep a confirmed session available for another read if the link survived.
    if (client.connected && phase !== "keymap") await client.disconnect();
  } finally {
    state.connecting = false;
    state.connectingTransport = null;
    renderBattery(state.bluetooth);
    renderAll();
    if (document.activeElement === document.body) {
      if (editorReady() && state.panel === "keymap") $(`layer-tab-${state.layerIndex}`)?.focus();
      else if (client.connected) $("connection-title").focus();
      else $(transport === "usb" ? "connect" : "connect-bluetooth").focus();
    }
  }
}

$("connect").addEventListener("click", () => connectEditor("usb"));
$("connect-bluetooth").addEventListener("click", () => connectEditor("bluetooth"));

$("disconnect").addEventListener("click", () => guarded(async () => {
  state.disconnectRequested = true;
  state.connectionFailure = null;
  try {
    await client.disconnect();
  } finally {
    state.disconnectRequested = false;
  }
  if (document.activeElement === document.body) $("connection-title").focus();
}));

$("guide-disconnect").addEventListener("click", () => $("disconnect").click());
$("retry-keymap").addEventListener("click", () => $("reload").click());

$("reload").addEventListener("click", () => guarded(async () => {
  const epoch = client.connectionEpoch;
  const name = activeKeyboardName();
  const transport = client.transport === "bluetooth" ? "Bluetooth" : "USB";
  if (state.locked) {
    const lock = await send("core", core.getLockState());
    checkEditorSession(epoch);
    state.locked = lock.locked;
  }
  if (state.locked) {
    renderDevice();
    setDirty(state.dirty);
    renderAll();
    log(`${activeKeyboardName()} is still locked. ${unlockHint()}`);
    return;
  }
  try {
    await loadAll();
    if (editorReady() && client.connectionEpoch === epoch) {
      notify({ kind: "ok", title: "Keymap refreshed" });
      log("keymap reloaded from the keyboard", "ok", { toast: false });
      if (document.activeElement === document.body) $(`layer-tab-${state.layerIndex}`)?.focus();
    }
  } catch (err) {
    if (client.connectionEpoch === epoch || (!client.connected && client.connectionEpoch === epoch + 1)) {
      state.connectionFailure = { ...describeStudioFailure(err, transport, "keymap"), name };
      renderDevice();
    }
    if (editorReady() && client.connectionEpoch === epoch) notify({ kind: "error", title: "Could not refresh the keymap", message: err.message });
    log(`refresh failed: ${err.message}`, "error", { toast: false });
  }
}));

async function persistKeymap(discardAll) {
  if (!canPersist()) return;
  const epoch = client.connectionEpoch;
  if (discardAll && !await confirmDialog(
    "Undo all unsaved changes?",
    "Restore the last saved keymap. All changes applied since your last save will be undone.",
    { confirmLabel: "Undo all", danger: true },
  )) return;
  if (!canPersist() || client.connectionEpoch !== epoch) return;

  const button = $(discardAll ? "discard" : "save");
  const label = button.textContent;
  state.saving = true;
  let outcome;
  try {
    button.textContent = discardAll ? "Undoing…" : "Saving…";
    renderDevice();
    setDirty(state.dirty);
    renderAll();
    outcome = await withToast(discardAll
      ? { title: "Undoing unsaved changes", failTitle: "Could not undo" }
      : { title: "Saving to keyboard", message: "Writing your changes to flash…", failTitle: "Could not save" }, async () => {
      if (discardAll) {
        const res = await send("keymap", keymapReq.discardChanges());
        checkEditorSession(epoch);
        if (!res.ok) throw new Error("The keyboard did not restore the saved keymap.");
        state.history = new BindingHistory();
        // Discard also reverts the selected physical layout. Do not expose
        // the previous positions if the readback is interrupted.
        state.keymap = null;
        await loadAll();
        checkEditorSession(epoch);
        return { title: "Unsaved changes undone", message: "Restored the last saved keymap.", log: "restored the last saved keymap" };
      }
      const res = await send("keymap", keymapReq.saveChanges());
      checkEditorSession(epoch);
      if (!res.result.ok) throw new Error(`The keyboard refused (code ${res.result.err}).`);
      // Editing is paused until this acknowledgment. A subsequent poll can
      // fail independently and must not turn an acknowledged save into a failure.
      state.history = new BindingHistory();
      setDirty(false);
      return { title: "Saved to keyboard", message: "Your changes now survive a restart.", log: "saved to flash" };
    });
  } finally {
    if (client.connectionEpoch === epoch) {
      state.saving = false;
      button.textContent = label;
      renderDevice();
      setDirty(state.dirty);
      renderAll();
      if (outcome && document.activeElement === document.body && editorReady() && state.panel === "keymap") {
        $(`layer-tab-${state.layerIndex}`)?.focus({ preventScroll: true });
      }
    }
  }
}

$("save").addEventListener("click", () => persistKeymap(false));
$("discard").addEventListener("click", () => persistKeymap(true));

// A layer change can span multiple requests, including rollback. Keep the
// entire operation on the initiating keyboard, even between requests.
async function changeLayers(notice, change) {
  if (!canEdit()) return;
  const epoch = client.connectionEpoch;
  const request = async (body, options) => {
    checkEditorSession(epoch);
    const response = await send("keymap", body, options);
    checkEditorSession(epoch);
    return response;
  };
  state.changingLayers = true;
  try {
    renderDevice();
    setDirty(state.dirty);
    renderAll();
    await withToast(notice, toast => change(request, epoch, toast));
  } finally {
    if (client.connectionEpoch === epoch) {
      state.changingLayers = false;
      renderDevice();
      setDirty(state.dirty);
      renderAll();
    }
  }
}

$("add-layer").addEventListener("click", () => changeLayers(
  { title: "Adding a layer", failTitle: "Could not add a layer" },
  async (request, epoch) => {
    const res = await request(keymapReq.addLayer());
    if (!res.result.ok) throw new Error(`the keyboard refused (code ${res.result.err})`);
    await loadKeymap(epoch);
    state.layerIndex = res.result.ok.index;
    state.keyPosition = null;
    await refreshDirty(epoch);
    const label = layerLabel(state.keymap.layers[state.layerIndex], state.layerIndex);
    return { title: `Added ${quoted(label)}`, message: "Double-click it to rename it." };
  },
));

$("remove-layer").addEventListener("click", () => guarded(async () => {
  const index = state.layerIndex;
  const doomed = state.keymap.layers[index];
  if (!await confirmDialog(
    `Remove layer \u201c${doomed.name || `Layer ${index}`}\u201d?`,
    "Its keys go with it, and any key that switches to it will do nothing. Undo all restores the last saved keymap.",
    { confirmLabel: "Remove", danger: true },
  )) return;
  // The question was about this layer; do not remove another one instead.
  if (state.layerIndex !== index || state.keymap?.layers[index] !== doomed) return;
  const label = quoted(layerLabel(doomed, index));
  await changeLayers({ title: `Removing ${label}`, failTitle: `Could not remove ${label}` }, async (request, epoch) => {
    const res = await request(keymapReq.removeLayer(index));
    if (!res.result.ok) throw new Error(`the keyboard refused (code ${res.result.err})`);
    state.layerIndex = Math.max(0, index - 1);
    state.keyPosition = null;
    await loadKeymap(epoch);
    await refreshDirty(epoch);
    return { title: `Removed ${label}`, message: "Undo all restores the last saved keymap." };
  });
}));

// Duplicate: ZMK Studio has no copy request, so add a layer, copy every key
// into it, then name it. The copy stays at the end of the list, where the
// firmware adds layers.
$("duplicate-layer").addEventListener("click", () => guarded(async () => {
  if (!canEdit()) return;
  const sourceIndex = state.layerIndex;
  const source = state.keymap.layers[sourceIndex];
  const sourceName = source.name || `Layer ${sourceIndex}`;
  const maxLength = state.keymap.maxLayerNameLength || undefined;
  const name = await promptDialog(`Duplicate “${sourceName}”`, {
    value: `${sourceName} copy`.slice(0, maxLength),
    placeholder: "Name for the copy",
    maxLength,
    confirmLabel: "Duplicate",
  });
  if (name === null) return;
  // The question was about this layer; do not copy another one instead.
  if (state.keymap?.layers[sourceIndex] !== source) return;

  let added = null;
  await changeLayers({ title: `Duplicating ${quoted(sourceName)}`, message: "Adding a layer\u2026", failTitle: `Could not duplicate ${quoted(sourceName)}` }, async (request, epoch, toast) => {
    try {
      const res = await request(keymapReq.addLayer());
      if (!res.result.ok?.layer) throw new Error(`no layer could be added (code ${res.result.err})`);
      added = res.result.ok;
      const blank = added.layer.bindings;
      const bindings = source.bindings.slice(0, activeLayout().keys.length);
      for (const [position, binding] of bindings.entries()) {
        toast.update({ message: `Copying keys \u00b7 ${position + 1} of ${bindings.length}`, progress: (position + 1) / bindings.length });
        const current = blank[position];
        if (current && current.behaviorId === binding.behaviorId && current.param1 === binding.param1 && current.param2 === binding.param2) continue;
        const set = await request(keymapReq.setLayerBinding(added.layer.id, position, binding));
        if (set.code !== 0) throw new Error(`key ${position} could not be copied: ${BINDING_ERRORS[set.code] ?? set.code}`);
      }
      const label = name.trim();
      let copyName = added.layer.name || `Layer ${added.index}`;
      let note = "It is at the end of the layer list.";
      if (label) {
        toast.update({ message: "Naming the copy\u2026" });
        const named = await request(keymapReq.setLayerProps(added.layer.id, label));
        if (named.code === 0) copyName = label;
        else note = `Copied, but naming it failed (code ${named.code}).`;
      }
      state.layerIndex = added.index;
      state.keyPosition = null;
      added = null; // finished: nothing to roll back
      return { title: `Duplicated as ${quoted(copyName)}`, message: note, log: `duplicated ${sourceName} as ${copyName}` };
    } catch (err) {
      // A half-copied layer is worse than none: take it back out.
      if (added) {
        let removed = false;
        try {
          const rollback = await request(keymapReq.removeLayer(added.index));
          removed = rollback.result.ok === true;
        } catch { /* report the original failure and the uncertain copy */ }
        const outcome = removed ? "The incomplete copy was removed." : "Check for an incomplete layer before saving.";
        throw new Error(`${err.message}. ${outcome}`);
      }
      throw err;
    } finally {
      if (client.connected && client.connectionEpoch === epoch) {
        await loadKeymap(epoch);
        await refreshDirty(epoch);
      }
    }
  });
}));

const renameLayer = () => guarded(async () => {
  const layer = state.keymap.layers[state.layerIndex];
  const name = await promptDialog("Rename layer", {
    value: layer.name || "",
    placeholder: "Layer name",
    maxLength: state.keymap.maxLayerNameLength || undefined,
    confirmLabel: "Rename",
  });
  if (state.keymap?.layers[state.layerIndex] !== layer || name === null || name.trim() === (layer.name || "")) return;
  const before = layerLabel(layer, state.layerIndex);
  const after = name.trim() || `Layer ${state.layerIndex}`;
  await changeLayers({ title: `Renaming ${quoted(before)}`, failTitle: `Could not rename ${quoted(before)}` }, async (request, epoch) => {
    const res = await request(keymapReq.setLayerProps(layer.id, name.trim()));
    if (res.code !== 0) throw new Error(`the keyboard refused (code ${res.code})`);
    await loadKeymap(epoch);
    await refreshDirty(epoch);
    return { title: `Renamed to ${quoted(after)}`, message: `Was ${quoted(before)}.`, log: `renamed ${before} to ${after}` };
  });
});
$("rename-layer").addEventListener("click", renameLayer);

// Rename in place: double-click a layer, or press F2 on it.
$("layers").addEventListener("dblclick", (event) => {
  const tab = event.target.closest(".layer-tab");
  if (!tab || $("rename-layer").disabled) return;
  state.layerIndex = Number(tab.id.replace("layer-tab-", ""));
  renameLayer();
});
$("layers").addEventListener("keydown", (event) => {
  if (event.key !== "F2" || !event.target.closest(".layer-tab") || $("rename-layer").disabled) return;
  event.preventDefault();
  renameLayer();
});

const moveLayer = (delta) => {
  const from = state.layerIndex;
  const dest = from + delta;
  const label = quoted(layerLabel(state.keymap.layers[from], from));
  const side = delta < 0 ? "up" : "down";
  return changeLayers({ title: `Moving ${label} ${side}`, failTitle: `Could not move ${label}` }, async (request, epoch) => {
    const res = await request(keymapReq.moveLayer(from, dest), { bulk: true });
    if (!res.result.ok) throw new Error(`the keyboard refused (code ${res.result.err})`);
    useKeymap(res.result.ok);
    state.layerIndex = dest;
    await refreshDirty(epoch);
    return { title: `Moved ${label} ${side}`, message: `It is now layer ${dest}.` };
  });
};

$("move-up").addEventListener("click", () => moveLayer(-1));
$("move-down").addEventListener("click", () => moveLayer(1));

$("layout").addEventListener("change", (event) => guarded(async () => {
  const index = Number(event.target.value);
  await changeLayers({ title: "Changing layout", failTitle: "Could not change layout" }, async (request, epoch) => {
    const res = await request(keymapReq.setActivePhysicalLayout(index), { bulk: true });
    if (!res.result.ok) throw new Error(`The keyboard refused (code ${res.result.err}).`);
    useLayouts({ ...state.layouts, activeLayoutIndex: index });
    useKeymap(res.result.ok);
    await refreshDirty(epoch);
  });
}));

$("combo-new").addEventListener("click", () => {
  state.comboSelected = state.combos.length;
  state.comboDraft = {
    name: "",
    bindings: "&kp ",
    keyPositions: [],
    layers: [],
    timeoutMs: 50,
    requirePriorIdleMs: null,
    slowRelease: false,
    unknown: [],
  };
  state.comboError = "";
  state.keyPosition = null;
  refreshComboViews();
  $("combo-editor").querySelector("input")?.focus();
});

client.addEventListener("connected", () => setConnectedUi(true));
client.addEventListener("disconnected", () => {
  state.reconnecting = !state.disconnectRequested && Boolean(state.studioVerified || state.reconnecting);
  state.loadingKeymap = null;
  state.saving = false;
  state.changingLayers = false;
  $("save").textContent = "Save";
  $("discard").textContent = "Undo all";
  state.history = new BindingHistory();
  state.keymap = null;
  state.layouts = null;
  state.layerIndex = 0;
  state.keyPosition = null;
  state.withMods = 0;
  state.slot = "tap";
  state.trayForm = false;
  state.behaviors.clear();
  state.behaviorEpoch = null;
  setConnectedUi(false);
  renderAll();
  log("disconnected");
  if (!state.switching && state.panel !== "keymap") notify({ kind: "info", title: "Editor disconnected" });
});
client.addEventListener("warning", (event) => log(event.detail));
client.addEventListener("error", (event) => log(String(event.detail?.message ?? event.detail), "error"));
client.addEventListener("notification", (event) => {
  const note = event.detail;
  if (!note) return;
  if (note.kind === "unsavedChangesStatusChanged" && !state.history.busy) setDirty(note.unsaved);
  if (note.kind === "lockStateChanged") {
    const locked = Boolean(note.locked);
    if (state.locked === locked) return;
    state.locked = locked;
    renderDevice();
    setDirty(state.dirty);
    if (state.connecting) return;
    if (state.locked) {
      log("keyboard locked");
      renderAll();
    } else {
      // Unlocking is what the keymap was waiting for.
      const epoch = client.connectionEpoch;
      const name = activeKeyboardName();
      const transport = client.transport === "bluetooth" ? "Bluetooth" : "USB";
      loadAll()
        .then(() => {
          log("keyboard unlocked", "ok", { toast: false });
          if (editorReady() && (document.activeElement === document.body || !document.activeElement.checkVisibility()) && state.panel === "keymap") {
            $(`layer-tab-${state.layerIndex}`)?.focus();
          }
        })
        .catch((err) => {
          if (!state.loadingKeymap && (client.connectionEpoch === epoch || (!client.connected && client.connectionEpoch === epoch + 1))) {
            state.connectionFailure = { ...describeStudioFailure(err, transport, "keymap"), name };
            renderDevice();
          }
          log(err.message, "error", { toast: false });
        });
    }
  }
});

// The board is sized from its column, which also changes when the tray opens or
// a scrollbar appears, not only when the window resizes.
{
  const fitter = new ResizeObserver(() => fitBoard());
  fitter.observe(document.querySelector(".stage"));
  // The free height also changes inside the stage: notices, the key test.
  fitter.observe(document.querySelector(".board-fit"));
}
new ResizeObserver(([entry]) => {
  const height = `${entry.target.offsetHeight}px`;
  if (document.documentElement.style.getPropertyValue("--topbar-h") !== height) document.documentElement.style.setProperty("--topbar-h", height);
}).observe(document.querySelector(".topbar"));
new ResizeObserver(([{ target, contentRect }]) => {
  target.placeholder = contentRect.width < 215 ? "Search" : target.getAttribute("aria-label");
}).observe($("find-key"));

setConnectedUi(false);
battery.start();

// The main editor can start while the server reports which tools it exposes.
renderAll();
showPanel("keymap");
api("/api/config").then(({ corneTools }) => {
  if (!corneTools) return;
  state.corneTools = true;
  $("nav-combos").hidden = false;
  $("nav-firmware").hidden = false;
  renderDevice();
  loadCombos();
  refreshRepoState();
  window.addEventListener("focus", refreshRepoState);
}).catch((err) => log(err.message, "warning", { toast: false }));
