'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

const STORAGE_KEY = 'meetily.dialogSizes.v1';
const VIEWPORT_MARGIN = 12;

type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface Size {
  width: number;
  height: number;
}

interface DialogBox extends Size {
  pinned: boolean;
  left: number;
  top: number;
  autoScroll: boolean;
}

interface DragSession {
  dir: ResizeDirection;
  pointerId: number;
  startX: number;
  startY: number;
  startLeft: number;
  startTop: number;
  startWidth: number;
  startHeight: number;
  autoScroll: boolean;
}

function clamp(value: number, min: number, max: number): number {
  const upper = Math.max(min, max);
  return Math.min(Math.max(value, min), upper);
}

function readAllStoredSizes(): Record<string, Size> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readStoredSize(key: string): Size | null {
  const item = readAllStoredSizes()[key];
  if (
    item &&
    typeof item.width === 'number' &&
    typeof item.height === 'number' &&
    Number.isFinite(item.width) &&
    Number.isFinite(item.height) &&
    item.width > 0 &&
    item.height > 0
  ) {
    return { width: item.width, height: item.height };
  }
  return null;
}

function writeStoredSize(key: string, size: Size | null): void {
  if (typeof window === 'undefined') return;
  try {
    const all = readAllStoredSizes();
    if (size) {
      all[key] = size;
    } else {
      delete all[key];
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // localStorage 不可用时忽略记忆，不影响拖拽本身
  }
}

const HANDLE_CLASS: Record<ResizeDirection, string> = {
  n: 'top-0 left-3 right-3 h-1.5 cursor-ns-resize',
  s: 'bottom-0 left-3 right-3 h-2 cursor-ns-resize',
  w: 'left-0 top-3 bottom-3 w-1.5 cursor-ew-resize',
  e: 'right-0 top-3 bottom-3 w-1.5 cursor-ew-resize',
  nw: 'top-0 left-0 h-3 w-3 cursor-nwse-resize z-30',
  ne: 'top-0 right-0 h-3 w-3 cursor-nesw-resize z-30',
  sw: 'bottom-0 left-0 h-3 w-3 cursor-nesw-resize z-30',
  se: 'bottom-0 right-0 h-4 w-4 cursor-nwse-resize z-30',
};

const DIRECTIONS: ResizeDirection[] = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];

interface UseResizableDialogOptions {
  storageKey: string;
  enabled?: boolean;
  minWidth?: number;
  minHeight?: number;
}

export function useResizableDialog({
  storageKey,
  enabled = true,
  minWidth = 320,
  minHeight = 200,
}: UseResizableDialogOptions) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const boxRef = useRef<DialogBox | null>(null);

  const [box, setBoxState] = useState<DialogBox | null>(() => {
    if (!enabled) return null;
    const saved = readStoredSize(storageKey);
    return saved
      ? { ...saved, pinned: false, left: 0, top: 0, autoScroll: false }
      : null;
  });

  const setBox = useCallback((next: DialogBox | null) => {
    boxRef.current = next;
    setBoxState(next);
  }, []);

  // 初次恢复记忆尺寸时，若外层原本未声明滚动方式，按需开启纵向滚动避免固定高度裁切内容
  useLayoutEffect(() => {
    if (!enabled || !boxRef.current) return;
    const el = containerRef.current;
    if (!el) return;
    const overflowY = window.getComputedStyle(el).overflowY;
    if (overflowY === 'visible' && !boxRef.current.autoScroll) {
      const current = boxRef.current;
      setBox({ ...current, autoScroll: true });
    }
  }, [enabled, setBox]);

  const handlePointerDown = useCallback(
    (dir: ResizeDirection) => (e: React.PointerEvent<HTMLDivElement>) => {
      if (!enabled || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const overflowY = window.getComputedStyle(el).overflowY;

      dragRef.current = {
        dir,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startLeft: rect.left,
        startTop: rect.top,
        startWidth: rect.width,
        startHeight: rect.height,
        autoScroll: overflowY !== 'hidden',
      };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [enabled]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      e.preventDefault();

      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const minW = Math.min(minWidth, vw - VIEWPORT_MARGIN * 2);
      const minH = Math.min(minHeight, vh - VIEWPORT_MARGIN * 2);

      let left = drag.startLeft;
      let top = drag.startTop;
      let width = drag.startWidth;
      let height = drag.startHeight;

      if (drag.dir.includes('e')) {
        width = clamp(drag.startWidth + dx, minW, vw - VIEWPORT_MARGIN - drag.startLeft);
      } else if (drag.dir.includes('w')) {
        width = clamp(drag.startWidth - dx, minW, drag.startLeft + drag.startWidth - VIEWPORT_MARGIN);
        left = drag.startLeft + drag.startWidth - width;
      }

      if (drag.dir.includes('s')) {
        height = clamp(drag.startHeight + dy, minH, vh - VIEWPORT_MARGIN - drag.startTop);
      } else if (drag.dir.includes('n')) {
        height = clamp(drag.startHeight - dy, minH, drag.startTop + drag.startHeight - VIEWPORT_MARGIN);
        top = drag.startTop + drag.startHeight - height;
      }

      setBox({
        pinned: true,
        left,
        top,
        width: Math.round(width),
        height: Math.round(height),
        autoScroll: drag.autoScroll,
      });
    },
    [minWidth, minHeight, setBox]
  );

  const handlePointerEnd = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      dragRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      const current = boxRef.current;
      if (current) {
        writeStoredSize(storageKey, { width: current.width, height: current.height });
      }
    },
    [storageKey]
  );

  const resetSize = useCallback(() => {
    dragRef.current = null;
    writeStoredSize(storageKey, null);
    setBox(null);
  }, [storageKey, setBox]);

  // 应用窗口尺寸变化时，把已固定位置的弹窗收敛回可视区域内
  useEffect(() => {
    if (!enabled) return;
    const onWindowResize = () => {
      const current = boxRef.current;
      if (!current || !current.pinned) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const maxW = vw - VIEWPORT_MARGIN * 2;
      const maxH = vh - VIEWPORT_MARGIN * 2;
      const width = Math.min(current.width, maxW);
      const height = Math.min(current.height, maxH);
      const left = clamp(current.left, VIEWPORT_MARGIN, Math.max(VIEWPORT_MARGIN, vw - VIEWPORT_MARGIN - width));
      const top = clamp(current.top, VIEWPORT_MARGIN, Math.max(VIEWPORT_MARGIN, vh - VIEWPORT_MARGIN - height));
      if (
        left !== current.left ||
        top !== current.top ||
        width !== current.width ||
        height !== current.height
      ) {
        setBox({ ...current, left, top, width, height });
      }
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, [enabled, setBox]);

  const style = useMemo<React.CSSProperties>(() => {
    if (!enabled || !box) return {};
    const maxWidth = 'calc(100vw - 24px)';
    const maxHeight = 'calc(100vh - 24px)';
    if (!box.pinned) {
      return {
        width: box.width,
        height: box.height,
        maxWidth,
        maxHeight,
        overflowY: box.autoScroll ? 'auto' : undefined,
      };
    }
    return {
      position: 'fixed',
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      margin: 0,
      transform: 'none',
      maxWidth,
      maxHeight,
      overflowY: box.autoScroll ? 'auto' : undefined,
    };
  }, [box, enabled]);

  const handles = useMemo(() => {
    if (!enabled) return null;
    return (
      <>
        {DIRECTIONS.map((dir) => (
          <div
            key={dir}
            data-dialog-resize-handle={dir}
            className={cn(
              'absolute touch-none select-none z-20',
              HANDLE_CLASS[dir],
              dir === 'se' && 'rounded-br-[4px] hover:bg-primary/15'
            )}
            title={dir === 'se' ? '拖拽调整大小，双击恢复默认尺寸' : '拖拽调整大小'}
            onPointerDown={handlePointerDown(dir)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            onLostPointerCapture={handlePointerEnd}
            onDoubleClick={dir === 'se' ? (e) => { e.stopPropagation(); resetSize(); } : undefined}
          >
            {dir === 'se' && (
              <svg
                className="pointer-events-none absolute bottom-0.5 right-0.5 h-3 w-3 text-muted-foreground/50"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
              >
                <path d="M10 2L2 10M10 6L6 10" />
              </svg>
            )}
          </div>
        ))}
      </>
    );
  }, [enabled, handlePointerDown, handlePointerMove, handlePointerEnd, resetSize]);

  return { containerRef, style, handles, resetSize };
}

interface ResizableModalCardProps extends React.HTMLAttributes<HTMLDivElement> {
  storageKey: string;
  minWidth?: number;
  minHeight?: number;
}

/** 供非 Radix（手写遮罩）的业务弹窗复用同一套缩放与尺寸记忆能力 */
export function ResizableModalCard({
  storageKey,
  minWidth,
  minHeight,
  className,
  style,
  children,
  ...rest
}: ResizableModalCardProps) {
  const { containerRef, style: resizeStyle, handles } = useResizableDialog({
    storageKey,
    minWidth,
    minHeight,
  });

  return (
    <div
      ref={containerRef}
      className={cn('relative', className)}
      style={{ ...resizeStyle, ...style }}
      {...rest}
    >
      {children}
      {handles}
    </div>
  );
}
