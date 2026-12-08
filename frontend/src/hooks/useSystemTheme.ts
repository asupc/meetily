'use client';

import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';
export type ThemePreference = 'system' | 'light' | 'dark';

const QUERY = '(prefers-color-scheme: dark)';
const THEME_STORAGE_KEY = 'meetily.themePreference.v1';
const THEME_CHANGE_EVENT = 'meetily-theme-preference-changed';

function readSystemTheme(): ThemeMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia(QUERY).matches ? 'dark' : 'light';
}

export function readThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 'system';
}

export function writeThemePreference(preference: ThemePreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Ignore storage errors
  }
  window.dispatchEvent(new CustomEvent<ThemePreference>(THEME_CHANGE_EVENT, { detail: preference }));
}

/**
 * 监听系统深浅色与用户手动偏好，返回当前生效主题（light / dark）。
 */
export function useThemePreference() {
  const [systemTheme, setSystemTheme] = useState<ThemeMode>(readSystemTheme);
  const [preference, setPreferenceState] = useState<ThemePreference>(readThemePreference);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const media = typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null;
    const handleMediaChange = (event: MediaQueryListEvent) => {
      setSystemTheme(event.matches ? 'dark' : 'light');
    };
    if (media) {
      setSystemTheme(media.matches ? 'dark' : 'light');
      media.addEventListener('change', handleMediaChange);
    }

    const handlePreferenceEvent = (event: Event) => {
      const detail = (event as CustomEvent<ThemePreference>).detail;
      if (detail === 'system' || detail === 'light' || detail === 'dark') {
        setPreferenceState(detail);
      } else {
        setPreferenceState(readThemePreference());
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) {
        setPreferenceState(readThemePreference());
      }
    };

    window.addEventListener(THEME_CHANGE_EVENT, handlePreferenceEvent);
    window.addEventListener('storage', handleStorage);
    return () => {
      media?.removeEventListener('change', handleMediaChange);
      window.removeEventListener(THEME_CHANGE_EVENT, handlePreferenceEvent);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const resolvedTheme: ThemeMode = preference === 'system' ? systemTheme : preference;

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    writeThemePreference(next);
  }, []);

  const toggleTheme = useCallback(() => {
    const next: ThemePreference = resolvedTheme === 'dark' ? 'light' : 'dark';
    setPreference(next);
  }, [resolvedTheme, setPreference]);

  return {
    preference,
    resolvedTheme,
    setPreference,
    toggleTheme,
  };
}

/**
 * 跟随系统或用户偏好。返回当前生效主题，并在变化时更新。
 */
export function useSystemTheme(): ThemeMode {
  const { resolvedTheme } = useThemePreference();
  return resolvedTheme;
}

/**
 * 把 `dark` 类同步到 <html>。静态导出下 layout 的 SSR 结果没有该类，
 * 靠 React 属性 hydration 补不上去，必须在客户端直接写 DOM。
 */
export function useSystemThemeClass(): ThemeMode {
  const theme = useSystemTheme();

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  return theme;
}

export default useSystemTheme;
