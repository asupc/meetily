'use client';

import { useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';

const QUERY = '(prefers-color-scheme: dark)';

function readSystemTheme(): ThemeMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia(QUERY).matches ? 'dark' : 'light';
}

/**
 * 跟随系统深浅色。返回当前主题，并在系统主题变化时更新。
 * 调用方负责把 `dark` 类挂到 <html> 上。
 */
export function useSystemTheme(): ThemeMode {
  const [theme, setTheme] = useState<ThemeMode>(readSystemTheme);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const media = window.matchMedia(QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      setTheme(event.matches ? 'dark' : 'light');
    };
    setTheme(media.matches ? 'dark' : 'light');
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, []);

  return theme;
}

export default useSystemTheme;
