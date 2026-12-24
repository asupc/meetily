'use client';

import React, { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useThemePreference, type ThemePreference } from '@/hooks/useSystemTheme';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

const OPTIONS: Array<{ value: ThemePreference; label: string; Icon: typeof Sun }> = [
  { value: 'light', label: '浅色 · 阳极铝', Icon: Sun },
  { value: 'system', label: '跟随系统', Icon: Monitor },
  { value: 'dark', label: '深色 · 石墨机架', Icon: Moon },
];

interface ThemeSwitcherProps {
  variant?: 'segmented' | 'cards';
  className?: string;
}

/**
 * 仪器拨动开关式主题切换器：浅色（阳极铝）/ 跟随系统 / 深色（石墨机架）。
 */
export function ThemeSwitcher({ variant = 'segmented', className }: ThemeSwitcherProps) {
  const { preference, setPreference } = useThemePreference();
  // 首帧与静态预渲染 HTML（默认 system）保持一致，挂载后再反映本地持久化偏好，避免 hydration mismatch
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setHydrated(true);
  }, []);
  const current = hydrated ? preference : 'system';

  if (variant === 'cards') {
    return (
      <div className={cn('grid grid-cols-3 gap-2.5', className)} role="radiogroup" aria-label="界面主题">
        {OPTIONS.map(({ value, label, Icon }) => {
          const active = current === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setPreference(value)}
              className={cn(
                'hw-key flex flex-col items-start gap-2.5 px-3.5 py-3 text-left',
                active && 'border-primary bg-primary/10 text-foreground'
              )}
            >
              <div className="flex w-full items-center justify-between">
                <Icon className={cn('h-4 w-4', active ? 'text-primary' : 'text-muted-foreground')} />
                <span
                  className="hw-led"
                  style={{
                    backgroundColor: active ? 'hsl(var(--primary))' : 'hsl(var(--border))',
                    boxShadow: active ? '0 0 6px hsl(var(--primary) / 0.6)' : 'none',
                  }}
                />
              </div>
              <span className="text-xs font-medium">{label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'inline-flex items-center gap-0.5 rounded-[3px] border border-border bg-muted p-[2px]',
        className
      )}
      role="radiogroup"
      aria-label="界面主题"
    >
      {OPTIONS.map(({ value, label, Icon }) => {
        const active = current === value;
        return (
          <Tooltip key={value}>
            <TooltipTrigger asChild>
              <button
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={label}
                onClick={() => setPreference(value)}
                className={cn(
                  'flex h-6 w-7 items-center justify-center rounded-[2px] transition-colors',
                  active
                    ? 'bg-card text-primary shadow-[0_1px_0_rgba(0,0,0,0.15)]'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{label}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}
