'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { ThemeSwitcher } from '@/components/ThemeSwitcher';

function formatTimecode(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function getRouteMeta(pathname: string | null) {
  if (pathname === '/settings') return { code: '03', en: 'RACK · SETTINGS', zh: '机架设置' };
  if (pathname?.startsWith('/meeting-details')) return { code: '02', en: 'TAPE · REVIEW', zh: '磁带回放与纪要' };
  if (pathname?.startsWith('/notes')) return { code: '04', en: 'FIELD · NOTES', zh: '会议笔记' };
  return { code: '01', en: 'TRANSPORT · STUDIO', zh: '走带录音工作台' };
}

/**
 * 全局顶部机架横梁：路由丝印铭牌 + 全局录音计时状态牌 + 三态主题拨动开关。
 */
export function TopRackBar() {
  const pathname = usePathname();
  const meta = getRouteMeta(pathname);
  const { isRecording, isPaused, activeDuration, isStartingRecording, isProcessing } = useRecordingState();

  return (
    <header className="h-11 shrink-0 border-b border-border bg-card/60 px-4 flex items-center justify-between gap-3 select-none">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-[3px] h-3.5 bg-primary rounded-[1px] shrink-0" />
        <span className="font-mono text-[10px] font-semibold tracking-[0.14em] text-primary shrink-0">
          {meta.code}
        </span>
        <span className="hidden md:inline font-mono text-[10px] tracking-[0.14em] text-muted-foreground shrink-0">
          {meta.en}
        </span>
        <span className="hidden md:inline text-border">/</span>
        <span className="text-xs font-semibold text-foreground truncate">{meta.zh}</span>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        <div
          className="hidden sm:flex h-7 items-center gap-2 rounded-[3px] border border-border bg-muted/60 px-2.5"
          title="全局录音状态"
        >
          {isRecording ? (
            isPaused ? (
              <>
                <span className="hw-led bg-amber-500" />
                <span className="font-mono text-[10px] font-semibold tracking-wider text-amber-600 dark:text-amber-400">PAUSE</span>
              </>
            ) : (
              <>
                <span className="hw-led bg-primary animate-led-blink" />
                <span className="font-mono text-[10px] font-semibold tracking-wider text-primary">REC</span>
              </>
            )
          ) : isStartingRecording ? (
            <>
              <span className="hw-led bg-amber-500 animate-led-blink" />
              <span className="text-[11px] text-muted-foreground">启动中</span>
            </>
          ) : isProcessing ? (
            <>
              <span className="hw-led bg-amber-500 animate-led-blink" />
              <span className="text-[11px] text-muted-foreground">转写收尾</span>
            </>
          ) : (
            <>
              <span className="hw-led bg-emerald-500" />
              <span className="font-mono text-[10px] tracking-wider text-muted-foreground">READY</span>
            </>
          )}
          {isRecording && (
            <span className="font-mono text-xs tabular-nums text-foreground border-l border-border pl-2">
              {formatTimecode(activeDuration ?? 0)}
            </span>
          )}
        </div>

        <div className="hidden sm:block h-4 w-px bg-border" />
        <ThemeSwitcher />
      </div>
    </header>
  );
}
