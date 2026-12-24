import React from 'react';
import type { OnboardingContainerProps } from '@/types/onboarding';

export function OnboardingContainer({ title, description, children }: OnboardingContainerProps) {
  return (
    <div
      className="fixed inset-0 bg-background flex items-center justify-center z-50 overflow-hidden p-4 sm:p-6"
      style={{
        backgroundImage:
          'linear-gradient(to right, hsl(var(--foreground) / 0.035) 1px, transparent 1px), linear-gradient(to bottom, hsl(var(--foreground) / 0.035) 1px, transparent 1px)',
        backgroundSize: '32px 32px',
      }}
    >
      <div className="hw-panel relative w-full max-w-xl max-h-full flex flex-col overflow-hidden">
        <span className="hw-screw absolute left-2 top-2 z-10" />
        <span className="hw-screw absolute right-2 top-2 z-10" />
        <span className="hw-screw absolute left-2 bottom-2 z-10" />
        <span className="hw-screw absolute right-2 bottom-2 z-10" />

        {/* 设备铭牌眉栏 */}
        <div className="shrink-0 bg-[#16181b] text-[#f5f4f0] pl-7 pr-7 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-[2px] h-3.5">
              <span className="w-[2px] h-2 bg-primary" />
              <span className="w-[2px] h-3.5 bg-primary" />
              <span className="w-[2px] h-2.5 bg-primary" />
              <span className="w-[2px] h-1.5 bg-primary" />
            </div>
            <span className="font-mono text-[10px] font-semibold tracking-[0.18em]">MEETILY · INITIAL SETUP</span>
          </div>
          <div className="flex items-center gap-2 font-mono text-[10px] text-[#9da0a8]">
            <span className="hw-led !w-1.5 !h-1.5 bg-emerald-500" />
            MT-05
          </div>
        </div>

        {/* Header */}
        <div className="px-7 pt-6 pb-4 border-b border-border flex-shrink-0">
          <div className="hw-label mb-2">Setup Wizard · 设备初始化</div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground animate-fade-in-up">
            {title}
          </h1>
          {description && (
            <p className="text-sm text-muted-foreground mt-2 animate-fade-in-up delay-75">
              {description}
            </p>
          )}
        </div>

        {/* Content - Scrollable */}
        <div className="flex-1 overflow-y-auto custom-scrollbar px-7 py-6">
          {children}
        </div>
      </div>
    </div>
  );
}
