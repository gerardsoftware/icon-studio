// The studio's keyboard shortcuts, defined once: the components bind them through `useStudioHotkeys` and the
// shortcuts dialog lists them, so a binding and its label can never disagree.

import { useHotkeys } from '@tanstack/react-hotkeys';
import type { HotkeyChord, UseHotkeyDefinition } from '@tanstack/react-hotkeys';

export type StudioHotkeyGroup = 'Canvas' | 'Layers' | 'History' | 'Studio';

export interface StudioHotkey {
  /** Every chord that runs the shortcut; the dialog shows them all. */
  readonly keys: ReadonlyArray<HotkeyChord>;
  readonly label: string;
  readonly group: StudioHotkeyGroup;
  /** Fires while a text field has focus too. Every other shortcut leaves typing alone. */
  readonly isAllowedInInputs?: true;
}

export const StudioHotkeyGroups: ReadonlyArray<StudioHotkeyGroup> = ['Canvas', 'Layers', 'History', 'Studio'];

const Arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const;

export const StudioHotkeys = {
  // The browser's paste event supplies image data without a separate clipboard permission prompt.
  pasteImage: { keys: ['Mod+V'], label: 'Paste Image or SVG', group: 'Canvas' },
  zoomIn: { keys: ['Mod+=', '='], label: 'Zoom In', group: 'Canvas' },
  zoomOut: { keys: ['Mod+-', '-'], label: 'Zoom Out', group: 'Canvas' },
  resetView: { keys: ['Mod+0', '0'], label: 'Fit and Reset the View', group: 'Canvas' },
  toggleRulers: { keys: ['Shift+R'], label: 'Show or Hide Rulers and Guides', group: 'Canvas' },
  toggleKeylines: { keys: ['G'], label: 'Show or Hide Keylines', group: 'Canvas' },
  pan: { keys: ['Space'], label: 'Hold and Drag to Pan', group: 'Canvas' },
  nudge: { keys: Arrows, label: 'Nudge Layer 1%', group: 'Layers' },
  nudgeCoarse: { keys: Arrows.map((arrow) => `Shift+${arrow}` as const), label: 'Nudge Layer 5%', group: 'Layers' },
  nudgeFine: { keys: Arrows.map((arrow) => `Alt+${arrow}` as const), label: 'Nudge Layer 0.25%', group: 'Layers' },
  cancel: { keys: ['Escape'], label: 'Cancel Drag or Deselect', group: 'Layers', isAllowedInInputs: true },
  toggleVisibility: { keys: ['H'], label: 'Show or Hide Layer', group: 'Layers' },
  selectAll: { keys: ['Mod+A'], label: 'Select All Layers', group: 'Layers' },
  groupLayers: { keys: ['Mod+G'], label: 'Group Selected Layers', group: 'Layers' },
  ungroupLayers: { keys: ['Mod+Shift+G'], label: 'Ungroup Layers', group: 'Layers' },
  duplicateLayer: { keys: ['Mod+D'], label: 'Duplicate Layer', group: 'Layers' },
  deleteLayer: { keys: ['Backspace', 'Delete'], label: 'Delete Layer', group: 'Layers' },
  raiseLayer: { keys: [']'], label: 'Move Layer Up', group: 'Layers' },
  lowerLayer: { keys: ['['], label: 'Move Layer Down', group: 'Layers' },
  selectNext: { keys: ['J'], label: 'Select Next Layer', group: 'Layers' },
  selectPrevious: { keys: ['K'], label: 'Select Previous Layer', group: 'Layers' },
  undo: { keys: ['Mod+Z'], label: 'Undo', group: 'History' },
  redo: { keys: ['Mod+Shift+Z'], label: 'Redo', group: 'History' },
  showDesign: { keys: ['1'], label: 'Design Tab', group: 'Studio' },
  showBuild: { keys: ['2'], label: 'Build Tab', group: 'Studio' },
  showRecipe: { keys: ['3'], label: 'Recipe Tab', group: 'Studio' },
  openExport: { keys: ['Mod+E'], label: 'Export Icons', group: 'Studio' },
  openImport: { keys: ['Mod+O'], label: 'Open icon.json or ZIP', group: 'Studio' },
  saveProject: { keys: ['Mod+S'], label: 'Save Project', group: 'Studio', isAllowedInInputs: true },
  toggleTheme: { keys: ['Mod+Shift+L'], label: 'Switch Light and Dark Theme', group: 'Studio' },
  showShortcuts: { keys: ['?'], label: 'Keyboard Shortcuts', group: 'Studio' },
} as const satisfies Record<string, StudioHotkey>;

export type StudioHotkeyId = keyof typeof StudioHotkeys;

export type StudioHotkeyHandlers = Partial<Record<StudioHotkeyId, (event: KeyboardEvent) => void>>;

/** The shortcuts of `group`, in definition order. */
export function listStudioHotkeys(group: StudioHotkeyGroup): ReadonlyArray<StudioHotkey> {
  return Object.values<StudioHotkey>(StudioHotkeys).filter((hotkey) => hotkey.group === group);
}

/** Binds each shortcut that has a handler, for every one of its keys. `isEnabled` pauses them all. */
export function useStudioHotkeys(handlers: StudioHotkeyHandlers, isEnabled: boolean) {
  const definitions = Object.entries(handlers).flatMap(([id, handler]): ReadonlyArray<UseHotkeyDefinition> => {
    const hotkey: StudioHotkey | undefined = isStudioHotkeyId(id) ? StudioHotkeys[id] : undefined;
    if (!hotkey || !handler) {
      return [];
    }
    return hotkey.keys.map((key) => ({
      hotkey: key,
      callback: (event: KeyboardEvent) => handler(event),
      options: {
        enabled: isEnabled,
        ignoreInputs: hotkey.isAllowedInInputs !== true,
        // A popup that closes on Escape handles it first; the canvas should not also deselect.
        ignoreDefaultPrevented: hotkey.isAllowedInInputs === true,
        meta: { name: hotkey.label },
      },
    }));
  });
  useHotkeys(definitions);
}

function isStudioHotkeyId(id: string): id is StudioHotkeyId {
  return Object.hasOwn(StudioHotkeys, id);
}
