// The studio's color mode: a `system`, `light` or `dark` preference saved in localStorage, resolved against the
// OS setting and written to `<html>` as the `dark` class shadcn's `dark:` variant reads, and as `data-mode`.

import { useSyncExternalStore } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ThemeMode = 'light' | 'dark';

export const ThemeStorageKey = 'icon-studio:theme';
export const ThemePreferences: ReadonlyArray<ThemePreference> = ['light', 'dark', 'system'];
const DarkQuery = '(prefers-color-scheme: dark)';

/** The storage calls the theme needs, so tests can pass an in-memory store. */
export type ThemeStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** The effective mode: an explicit preference wins; `system` follows the OS. */
export function resolveThemeMode(preference: ThemePreference, prefersDark: boolean): ThemeMode {
  if (preference === 'system') {
    return prefersDark ? 'dark' : 'light';
  }
  return preference;
}

/** The saved preference, or `system` when nothing valid is saved or storage is unavailable. */
export function readThemePreference(storage: ThemeStorage | null): ThemePreference {
  try {
    const saved = storage?.getItem(ThemeStorageKey);
    return isThemePreference(saved) ? saved : 'system';
  } catch {
    return 'system';
  }
}

/** Saves `preference`; `system` clears the key so the OS setting applies on the next visit too. */
export function writeThemePreference(storage: ThemeStorage | null, preference: ThemePreference) {
  try {
    if (preference === 'system') {
      storage?.removeItem(ThemeStorageKey);
      return;
    }
    storage?.setItem(ThemeStorageKey, preference);
  } catch {
    // Private browsing can refuse storage; the mode still applies for this visit.
  }
}

/** The parts of `<html>` the mode is written to, so tests can pass a plain object. */
export interface ThemeRoot {
  readonly classList: Pick<DOMTokenList, 'toggle'>;
  readonly dataset: DOMStringMap;
  readonly style: Pick<CSSStyleDeclaration, 'colorScheme'>;
}

export function applyThemeMode(root: ThemeRoot, mode: ThemeMode) {
  root.classList.toggle('dark', mode === 'dark');
  root.dataset.mode = mode;
  root.style.colorScheme = mode;
}

/**
 * Runs in `<head>` before first paint, so the page never flashes the wrong mode. It repeats `readThemePreference`
 * and `resolveThemeMode` in plain script, as it cannot import modules.
 */
export const ThemeBootScript = `(function(){try{var p=localStorage.getItem(${JSON.stringify(ThemeStorageKey)});}catch(e){}var d=p==='dark'||(p!=='light'&&matchMedia(${JSON.stringify(DarkQuery)}).matches);var r=document.documentElement;r.classList.toggle('dark',d);r.dataset.mode=d?'dark':'light';r.style.colorScheme=d?'dark':'light';})();`;

export interface Theme {
  readonly preference: ThemePreference;
  readonly mode: ThemeMode;
  readonly setPreference: (preference: ThemePreference) => void;
}

/** Notifies `useTheme` readers when this tab changes the preference; other tabs fire `storage` events. */
const preferenceListeners = new Set<() => void>();

/**
 * The current theme. The preference and the OS setting are external stores, so the server render and hydration
 * use `system` and light, and the client then reads the real values without an extra effect.
 */
export function useTheme(): Theme {
  const preference = useSyncExternalStore(subscribePreference, readStoredPreference, getSystemPreference);
  const prefersDark = useSyncExternalStore(subscribeColorScheme, readPrefersDark, getPrefersLight);
  return {
    preference,
    mode: resolveThemeMode(preference, prefersDark),
    setPreference: (next) => {
      writeThemePreference(getStorage(), next);
      syncDocumentMode();
      for (const listener of preferenceListeners) {
        listener();
      }
    },
  };
}

/** Writes the resolved mode to `<html>`; the boot script did this for the first paint. */
function syncDocumentMode() {
  applyThemeMode(document.documentElement, resolveThemeMode(readStoredPreference(), readPrefersDark()));
}

function subscribePreference(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === ThemeStorageKey) {
      syncDocumentMode();
      onChange();
    }
  };
  preferenceListeners.add(onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    preferenceListeners.delete(onChange);
    window.removeEventListener('storage', onStorage);
  };
}

function subscribeColorScheme(onChange: () => void) {
  const query = window.matchMedia(DarkQuery);
  const onQueryChange = () => {
    syncDocumentMode();
    onChange();
  };
  query.addEventListener('change', onQueryChange);
  return () => query.removeEventListener('change', onQueryChange);
}

function readStoredPreference() {
  return readThemePreference(getStorage());
}

function readPrefersDark() {
  return window.matchMedia(DarkQuery).matches;
}

function getSystemPreference(): ThemePreference {
  return 'system';
}

function getPrefersLight() {
  return false;
}

function getStorage(): ThemeStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
