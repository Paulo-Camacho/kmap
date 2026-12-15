// Suggestions for the combo editor.
export const BINDING_EXAMPLES = [
  "&kp ESCAPE",
  "&sk LSHFT",
  "&mt LCTRL A",
  "&key_repeat",
  "&caps_word",
  "&none",
  "&trans",
  "&mo 1",
  "&lt 2 SPACE",
  "&tog 3",
  "&to 0",
  "&sl 2",
  "&mkp LCLK",
  "&mmv MOVE_UP",
  "&msc SCRL_DOWN",
  "&bt BT_SEL 0",
  "&out OUT_USB",
  "&rgb_ug RGB_TOG",
  "&bl BL_TOG",
  "&sys_reset",
  "&bootloader",
  "&soft_off",
  "&studio_unlock",
  "&ext_power EP_TOG",
];

// Short descriptions shown beside the live action picker.
export const BEHAVIOR_HELP = new Map([
  ["key press", "Press and release a key while held. The everyday binding."],
  ["sticky key", "Applies to the next key pressed, then releases. One-shot shift."],
  ["mod-tap", "Hold for the modifier, tap for the key."],
  ["key repeat", "Repeats whatever key was pressed last."],
  ["caps word", "Shifts letters until a non-word character ends it."],
  ["none", "Key does nothing, and does not fall through to a lower layer."],
  ["transparent", "Falls through to whatever the layer below has here."],
  ["momentary layer", "Layer is active only while the key is held."],
  ["layer tap", "Hold for the layer, tap for the key."],
  ["toggle layer", "Flips the layer on or off and leaves it there."],
  ["to layer", "Switches to this layer and turns off the others."],
  ["sticky layer", "Layer stays on for exactly one key press."],
  ["mouse button press", "Mouse click. LCLK, RCLK, MCLK."],
  ["mouse move", "Moves the pointer while held."],
  ["mouse scroll", "Scrolls while held."],
  ["bluetooth", "BT_SEL n picks a profile, BT_CLR forgets the current one, BT_NXT/BT_PRV cycle."],
  ["output selection", "Forces output to USB or BLE. OUT_TOG swaps."],
  ["rgb underglow", "RGB_TOG on/off, RGB_HUI/HUD hue, RGB_BRI/BRD brightness, RGB_EFF effect."],
  ["backlight", "BL_TOG on/off, BL_INC / BL_DEC brightness."],
  ["reset", "Reboots the keyboard."],
  ["bootloader", "Reboots into the bootloader so you can drop new firmware on it."],
  ["soft off", "Powers the keyboard down until the on-key or a reset wakes it."],
  ["studio unlock", "Unlocks live editing on keyboards that require it."],
  ["external power", "Cuts or restores power to peripherals like the display and LEDs."],
]);

export function scanLocalBehaviors(keymapText) {
  const labels = keymapText.matchAll(/^\s*([a-z_][\w]*)\s*:\s*[\w-]+\s*\{/gm);
  return Array.from(labels, ([, label]) => `&${label}`);
}
