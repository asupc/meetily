import React from 'react';
import { ModelStatus } from '../lib/whisper';
import { Button } from './ui/button';

interface ModelDownloadProgressProps {
  status: ModelStatus;
  modelName: string;
  onCancel?: () => void;
}

export function ModelDownloadProgress({ status, modelName, onCancel }: ModelDownloadProgressProps) {
  if (typeof status !== 'object' || !('Downloading' in status)) {
    return null;
  }

  const progress = status.Downloading.progress;
  const isCompleted = progress >= 100;

  return (
    <div className="hw-panel p-4">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center space-x-2">
          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
          <span className="text-sm font-medium text-signal-ink">
            {isCompleted ? '正在完成配置…' : `正在下载 ${modelName}`}
          </span>
        </div>
      </div>
      
      <div className="relative">
        <div className="w-full overflow-hidden rounded-[2px] border border-border/60 bg-muted h-2.5">
          <div
            className="bg-primary h-full transition-all duration-300 ease-out"
            style={{ width: `${Math.min(progress, 100)}%` }}
          />
        </div>
        <div className="flex justify-between text-xs text-signal-ink mt-1">
          <span>已完成 {Math.round(progress)}%</span>
          {!isCompleted && (
            <span className="animate-pulse">正在下载…</span>
          )}
        </div>
      </div>
      
      {isCompleted && (
        <div className="mt-2 text-xs text-green-700 dark:text-green-300">
          ✓ 下载完成，正在加载模型…
        </div>
      )}
    </div>
  );
}

interface ProgressRingProps {
  progress: number;
  size?: number;
  strokeWidth?: number;
}

export function ProgressRing({ progress, size = 40, strokeWidth = 3 }: ProgressRingProps) {
  const radius = (size - strokeWidth) / 2;
  const circumference = radius * 2 * Math.PI;
  const strokeDasharray = circumference;
  const strokeDashoffset = circumference - (progress / 100) * circumference;

  return (
    <div className="relative inline-flex items-center justify-center">
      <svg
        width={size}
        height={size}
        className="transform -rotate-90"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="hsl(var(--border))"
          strokeWidth={strokeWidth}
          fill="transparent"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke="hsl(var(--primary))"
          strokeWidth={strokeWidth}
          strokeDasharray={strokeDasharray}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap="round"
          fill="transparent"
          className="transition-all duration-300 ease-in-out"
        />
      </svg>
      <span className="absolute text-xs font-medium text-signal-ink">
        {Math.round(progress)}%
      </span>
    </div>
  );
}

interface DownloadSummaryProps {
  totalModels: number;
  downloadedModels: number;
  totalSizeMb: number;
}

export function DownloadSummary({ totalModels, downloadedModels, totalSizeMb }: DownloadSummaryProps) {
  const formatSize = (mb: number) => {
    if (mb >= 1000) return `${(mb / 1000).toFixed(1)}GB`;
    return `${mb}MB`;
  };

  return (
    <div className="bg-muted rounded-lg p-3 text-sm">
      <div className="flex items-center justify-between">
        <span className="text-foreground">
          📦 已就绪 {downloadedModels} / {totalModels} 个模型
        </span>
        <span className="text-muted-foreground">
          💾 共计 {formatSize(totalSizeMb)}
        </span>
      </div>
      {downloadedModels > 0 && (
        <div className="mt-1 text-xs text-green-600 dark:text-green-400">
          ✓ 模型完全在本地运行，转录过程无需联网
        </div>
      )}
    </div>
  );
}
