import { behaviors, keymap } from "./messages.js";

// Behavior IDs and parameters belong to the current firmware session.
// Layout selection, bindings and the dirty bit can change within that session.
export async function readStudioKeymap(read, catalog, progress) {
  progress(0.02, "Reading the keyboard layout…");
  const { layouts } = await read("keymap", keymap.getPhysicalLayouts(), { bulk: true });
  progress(0.1, "Reading available actions…", layouts);
  if (catalog === null) {
    const { ids } = await read("behaviors", behaviors.listAll());
    catalog = new Map();
    for (const [index, id] of ids.entries()) {
      const { details } = await read("behaviors", behaviors.getDetails(id));
      catalog.set(id, details);
      progress(0.1 + (index + 1) / ids.length * 0.75, "Reading available actions…");
    }
  }
  progress(0.85, "Reading layers and keys…");
  const { keymap: bindings } = await read("keymap", keymap.getKeymap(), { bulk: true });
  progress(0.95, "Checking for unsaved changes…");
  const { unsaved } = await read("keymap", keymap.checkUnsavedChanges());
  return { layouts, catalog, keymap: bindings, unsaved };
}

// ZMK can return extra positions for a smaller physical layout. Missing
// positions, however, cannot be edited or rolled back reliably.
export function hasCompleteBindings(layout, keymap) {
  const positions = layout?.keys.length;
  return Boolean(positions && keymap?.layers.length
    && keymap.layers.every(layer => layer.bindings.length >= positions));
}
