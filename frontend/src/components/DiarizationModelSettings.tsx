'use client';

import { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { Users, Download, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

interface DiarizationModelStatus {
  ready: boolean;
  missing: string[];
  total_bytes: number;
  model_dir: string;
}

export function DiarizationModelSettings() {
  const [status, setStatus] = useState<DiarizationModelStatus | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [percent, setPercent] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const next = await invoke<DiarizationModelStatus>('diarization_model_status');
      setStatus(next);
    } catch (error) {
      console.error('Failed to read diarization model status:', error);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<{ percent: number }>('diarization-model-download-progress', (event) => {
      setPercent(Math.round(event.payload.percent));
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleDownload = async () => {
    setIsDownloading(true);
    setPercent(0);
    try {
      const next = await invoke<DiarizationModelStatus>('diarization_download_model');
      setStatus(next);
      toast.success('说话人识别模型已就绪');
    } catch (error) {
      console.error('Failed to download diarization model:', error);
      toast.error('下载说话人识别模型失败');
    } finally {
      setIsDownloading(false);
    }
  };

  const sizeMb = status ? Math.round(status.total_bytes / (1024 * 1024)) : 0;

  return (
    <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0 mt-0.5">
            <Users className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground">说话人识别</h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              自动区分录音中的不同说话人（约 {sizeMb || 35} MB，完全本地运行）。录音保存后自动识别，可在转录面板中命名。
            </p>
          </div>
        </div>

        {status?.ready ? (
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-green-500/10 border border-green-500/25 text-xs font-medium text-green-700 dark:text-green-300 shrink-0">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>模型已就绪</span>
          </div>
        ) : (
          <Button
            size="sm"
            className="gap-2 shrink-0"
            onClick={() => void handleDownload()}
            disabled={isDownloading}
          >
            <Download className="w-4 h-4" />
            {isDownloading ? `下载中 ${percent}%` : '下载模型'}
          </Button>
        )}
      </div>
    </div>
  );
}
