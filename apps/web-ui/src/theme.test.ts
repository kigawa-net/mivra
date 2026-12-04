import { describe, expect, it } from 'vitest';
import {
  THEME_CYCLE,
  isThemeMode,
  nextThemeMode,
  readThemeMode,
  resolveTheme,
  saveThemeMode,
  THEME_STORAGE_KEY,
} from './theme';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

describe('theme', () => {
  it('resolves the system mode from the OS preference', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('keeps an explicit choice regardless of the OS preference', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('cycles system → light → dark → system', () => {
    expect(nextThemeMode('system')).toBe('light');
    expect(nextThemeMode('light')).toBe('dark');
    expect(nextThemeMode('dark')).toBe('system');
    expect(Object.keys(THEME_CYCLE)).toHaveLength(3);
  });

  it('ignores invalid stored values', () => {
    expect(isThemeMode('dark')).toBe(true);
    expect(isThemeMode('sepia')).toBe(false);
    expect(readThemeMode(memoryStorage({ [THEME_STORAGE_KEY]: 'sepia' }))).toBe('system');
    expect(readThemeMode(memoryStorage({ [THEME_STORAGE_KEY]: 'light' }))).toBe('light');
  });

  it('stores explicit modes and removes the key for system', () => {
    const storage = memoryStorage();
    saveThemeMode('dark', storage);
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    saveThemeMode('system', storage);
    expect(storage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });
});
