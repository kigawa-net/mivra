export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'mivra-theme';

/** Order used by the header toggle. */
export const THEME_CYCLE: Record<ThemeMode, ThemeMode> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};

const MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === 'string' && (MODES as readonly string[]).includes(value);
}

export function resolveTheme(mode: ThemeMode, prefersDark: boolean): ResolvedTheme {
  if (mode === 'system') return prefersDark ? 'dark' : 'light';
  return mode;
}

export function nextThemeMode(mode: ThemeMode): ThemeMode {
  return THEME_CYCLE[mode];
}

/** The saved preference, or "system" when nothing valid is stored. */
export function readThemeMode(storage: Pick<Storage, 'getItem'> | null = safeStorage()): ThemeMode {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY);
    return isThemeMode(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

/** Persist an explicit choice; "system" removes the override. */
export function saveThemeMode(mode: ThemeMode, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = safeStorage()): void {
  try {
    if (mode === 'system') storage?.removeItem(THEME_STORAGE_KEY);
    else storage?.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable (private mode); the in-memory state still applies.
  }
}

export function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Write the resolved theme to <html data-theme> and the native color-scheme. */
export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const theme = resolveTheme(mode, systemPrefersDark());
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }
  return theme;
}

type ThemeListener = (mode: ThemeMode) => void;
const listeners = new Set<ThemeListener>();

/** Notify in-app theme controls (header toggle, command palette) of a change. */
export function subscribeThemeMode(listener: ThemeListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Persist, apply and broadcast an explicit theme choice. */
export function setThemeMode(mode: ThemeMode): void {
  saveThemeMode(mode);
  applyTheme(mode);
  for (const listener of listeners) listener(mode);
}

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
