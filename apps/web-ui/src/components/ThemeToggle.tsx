import { useEffect, useState } from 'react';
import { Icon, type IconName } from './Icon';
import {
  applyTheme,
  nextThemeMode,
  readThemeMode,
  setThemeMode,
  subscribeThemeMode,
  type ThemeMode,
} from '../theme';

const LABELS: Record<ThemeMode, string> = {
  system: 'システム',
  light: 'ライト',
  dark: 'ダーク',
};

const ICONS: Record<ThemeMode, IconName> = {
  system: 'monitor',
  light: 'sun',
  dark: 'moon',
};

/**
 * Theme switch in the app header. Cycles system → light → dark and keeps
 * following the OS setting while "system" is selected.
 */
export function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>(() => readThemeMode());

  useEffect(() => subscribeThemeMode(setMode), []);

  useEffect(() => {
    applyTheme(mode);
    if (mode !== 'system') return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme('system');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [mode]);

  const next = nextThemeMode(mode);
  return <button
    type="button"
    className="icon-button theme-toggle"
    title={`テーマ: ${LABELS[mode]}（クリックで${LABELS[next]}）`}
    aria-label={`テーマ: ${LABELS[mode]}。クリックで${LABELS[next]}に切り替え`}
    onClick={() => {
      setThemeMode(next);
    }}
  >
    <Icon name={ICONS[mode]} size={15} />
  </button>;
}
