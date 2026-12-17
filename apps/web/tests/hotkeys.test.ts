import { normalizeHotkey } from '@tanstack/react-hotkeys';
import { describe, expect, it } from 'vite-plus/test';

import { StudioHotkeyGroups, StudioHotkeys, listStudioHotkeys } from '#studio/hotkeys';

describe('StudioHotkeys', () => {
  it.each(['mac', 'windows', 'linux'] as const)('binds each chord to one shortcut only on %s', (platform) => {
    const chords = Object.values(StudioHotkeys).flatMap((hotkey) =>
      hotkey.keys.map((key) => normalizeHotkey(key, platform)),
    );

    expect(chords.length).toBeGreaterThan(0);
    expect(new Set(chords).size).toBe(chords.length);
  });

  it('lists every shortcut under exactly one group, with none left empty', () => {
    const listed = StudioHotkeyGroups.flatMap((group) => listStudioHotkeys(group));

    expect(StudioHotkeyGroups.every((group) => listStudioHotkeys(group).length > 0)).toBe(true);
    expect(listed).toHaveLength(Object.keys(StudioHotkeys).length);
  });
});
