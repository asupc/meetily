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
 * 只负责读主题；`dark` 类由 useSystemThemeClass 直接写到 <html> 上。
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
