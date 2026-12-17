import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vite-plus/test';

import {
  ThemeBootScript,
  ThemeStorageKey,
  applyThemeMode,
  readThemePreference,
  resolveThemeMode,
  writeThemePreference,
} from '#studio/theme';
import type { ThemeRoot, ThemeStorage } from '#studio/theme';

function createStorage(entries: ReadonlyArray<readonly [string, string]> = []) {
  const items = new Map(entries);
  const storage: ThemeStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
  return { items, storage };
}

const RefusingStorage: ThemeStorage = {
  getItem: () => {
    throw new Error('denied');
  },
  setItem: () => {
    throw new Error('denied');
  },
  removeItem: () => {
    throw new Error('denied');
  },
};

function createRoot() {
  const classes = new Set<string>();
  const dataset: DOMStringMap = {};
  const root = {
    classList: {
      toggle: (name: string, force?: boolean) => {
        const isOn = force ?? !classes.has(name);
        if (isOn) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
        return isOn;
      },
    },
    dataset,
    style: { colorScheme: '' },
  } satisfies ThemeRoot;
  return { classes, root };
}

/** Runs the boot script against a fake document, saved value and OS setting. */
function runBootScript(saved: string | null, prefersDark: boolean) {
  const { classes, root } = createRoot();
  runInNewContext(ThemeBootScript, {
    document: { documentElement: root },
    localStorage: { getItem: () => saved },
    matchMedia: () => ({ matches: prefersDark }),
  });
  return { classes, root };
}

describe('resolveThemeMode', () => {
  it('follows the OS for system and honors an explicit choice', () => {
    expect(resolveThemeMode('system', true)).toBe('dark');
    expect(resolveThemeMode('system', false)).toBe('light');
    expect(resolveThemeMode('light', true)).toBe('light');
    expect(resolveThemeMode('dark', false)).toBe('dark');
  });
});

describe('theme storage', () => {
  it('round-trips a choice, and system clears the key', () => {
    const { items, storage } = createStorage();
    writeThemePreference(storage, 'dark');
    expect(readThemePreference(storage)).toBe('dark');
    writeThemePreference(storage, 'system');
    expect(items.has(ThemeStorageKey)).toBe(false);
    expect(readThemePreference(storage)).toBe('system');
  });

  it('falls back to system for an unknown value or unavailable storage', () => {
    expect(readThemePreference(createStorage([[ThemeStorageKey, 'sepia']]).storage)).toBe('system');
    expect(readThemePreference(RefusingStorage)).toBe('system');
    expect(readThemePreference(null)).toBe('system');
    expect(() => writeThemePreference(RefusingStorage, 'dark')).not.toThrow();
  });
});

describe('applyThemeMode', () => {
  it('sets the dark class with data-mode, and removes it for light', () => {
    const { classes, root } = createRoot();
    applyThemeMode(root, 'dark');
    expect(classes.has('dark')).toBe(true);
    expect(root.dataset.mode).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
    applyThemeMode(root, 'light');
    expect(classes.has('dark')).toBe(false);
    expect(root.dataset.mode).toBe('light');
  });
});

describe('ThemeBootScript', () => {
  it('applies the saved choice before the OS setting', () => {
    const dark = runBootScript('dark', false);
    expect(dark.classes.has('dark')).toBe(true);
    expect(dark.root.dataset.mode).toBe('dark');
    const light = runBootScript('light', true);
    expect(light.classes.has('dark')).toBe(false);
    expect(light.root.dataset.mode).toBe('light');
  });

  it('follows the OS when nothing is saved', () => {
    expect(runBootScript(null, true).classes.has('dark')).toBe(true);
    expect(runBootScript(null, false).classes.has('dark')).toBe(false);
  });
});
