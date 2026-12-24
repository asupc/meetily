'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import {
  CheckCircle2,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import {
  DEFAULT_QWEN_ASR_ENDPOINT,
  QWEN_ASR_MODEL_OPTIONS,
  QwenAsrDownloadSource,
  QwenAsrManagerStatus,
  loadQwenAsrPreferences,
  saveQwenAsrPreferences,
} from '@/lib/qwen-asr-preferences';

interface QwenAsrManagerPanelProps {
  onStatusChange?: (status: QwenAsrManagerStatus | null) => void;
}

interface QwenAsrManagerUpdatePayload {
  busy_action: string | null;
  status_message: string;
  last_error: string | null;
  recent_logs: string[];
  managed_running: boolean;
}

export function QwenAsrManagerPanel({ onStatusChange }: QwenAsrManagerPanelProps) {
  const initialPrefs = loadQwenAsrPreferences();
  const [endpoint, setEndpoint] = useState<string>(initialPrefs.endpoint);
  const [modelId, setModelId] = useState<string>(initialPrefs.modelId);
  const [downloadSource, setDownloadSource] = useState<QwenAsrDownloadSource>(
    initialPrefs.downloadSource
  );
  const [status, setStatus] = useState<QwenAsrManagerStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [actionLoading, setActionLoading] = useState<'start' | 'stop' | 'delete' | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const onStatusChangeRef = useRef(onStatusChange);
  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  const refreshStatus = useCallback(
    async (opts?: { endpoint?: string; modelId?: string; silent?: boolean }) => {
      const targetEndpoint = (opts?.endpoint ?? endpoint).trim() || DEFAULT_QWEN_ASR_ENDPOINT;
      const targetModel = (opts?.modelId ?? modelId).trim();
      if (!opts?.silent) {
        setRefreshing(true);
      }
      try {
        const res = await invoke<QwenAsrManagerStatus>('get_qwen_asr_manager_status_command', {
          endpoint: targetEndpoint,
          modelId: targetModel,
        });
        setStatus(res);
        onStatusChangeRef.current?.(res);
        if (res.busy_action) {
          setShowLogs(true);
        }
      } catch (err) {
        console.error('Failed to query Qwen3-ASR manager status:', err);
      } finally {
        if (!opts?.silent) {
          setRefreshing(false);
        }
      }
    },
    [endpoint, modelId]
  );

  // Initial fetch + refresh when modelId changes
  useEffect(() => {
    void refreshStatus();
  }, [modelId]);

  // Listen to backend manager updates (logs / stage transitions) without causing a /health feedback loop
  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;

    listen<QwenAsrManagerUpdatePayload>('qwen-asr-manager-update', (event) => {
      if (disposed) return;
      const payload = event.payload;
      let shouldFullRefresh = false;

      setStatus((prev) => {
        if (!prev) {
          shouldFullRefresh = true;
          return prev;
        }
        const finishedBusyTask = Boolean(prev.busy_action) && !payload.busy_action;
        const runningChanged = prev.managed_running !== payload.managed_running;
        if (finishedBusyTask || runningChanged) {
          shouldFullRefresh = true;
        }
        const next: QwenAsrManagerStatus = {
          ...prev,
          busy_action: payload.busy_action,
          status_message: payload.status_message,
          last_error: payload.last_error,
          recent_logs: payload.recent_logs,
          managed_running: payload.managed_running,
        };
        onStatusChangeRef.current?.(next);
        return next;
      });

      if (payload.busy_action) {
        setShowLogs(true);
      }
      if (shouldFullRefresh) {
        void refreshStatus({ silent: true });
      }
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Ignore outside Tauri
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshStatus]);

  const hasHealthError = Boolean(status?.health && !status.health.ready && !status.health.loading);

  // Poll health/status periodically while downloading, installing, or loading model into VRAM
  const shouldPoll = Boolean(
    status?.busy_action ||
      status?.health?.loading ||
      (status?.managed_running && !status?.health?.ready && !hasHealthError)
  );

  useEffect(() => {
    if (!shouldPoll) return;
    const timer = setInterval(() => {
      void refreshStatus({ silent: true });
    }, 2500);
    return () => clearInterval(timer);
  }, [shouldPoll, refreshStatus]);

  // Auto-scroll log viewer to bottom
  useEffect(() => {
    if (showLogs && logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [status?.recent_logs, showLogs]);

  const handleModelChange = (nextModel: string) => {
    setModelId(nextModel);
    saveQwenAsrPreferences({ modelId: nextModel, preferredEngine: 'qwen_asr' });
    void invoke('api_save_transcript_config', {
      provider: 'qwen_asr',
      model: nextModel,
      apiKey: null,
    }).catch(() => {
      // Ignore outside Tauri
    });
  };

  const handleSourceChange = (nextSource: QwenAsrDownloadSource) => {
    setDownloadSource(nextSource);
    saveQwenAsrPreferences({ downloadSource: nextSource, preferredEngine: 'qwen_asr' });
  };

  const handleEndpointChange = (nextEndpoint: string) => {
    setEndpoint(nextEndpoint);
    saveQwenAsrPreferences({ endpoint: nextEndpoint, preferredEngine: 'qwen_asr' });
  };

  const handleSetupAndDownload = async () => {
    setShowLogs(true);
    try {
      await invoke('setup_and_download_qwen_asr_command', {
        modelId,
        source: downloadSource,
      });
      toast.info('已开始初始化本地环境并下载模型，可在下方查看实时进度。');
      void refreshStatus({ silent: true });
    } catch (err: unknown) {
      const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      toast.error(msg);
    }
  };

  const handleStartServer = async () => {
    setActionLoading('start');
    setShowLogs(true);
    try {
      const res = await invoke<QwenAsrManagerStatus>('start_qwen_asr_server_command', {
        endpoint: endpoint.trim() || DEFAULT_QWEN_ASR_ENDPOINT,
        modelId,
        source: downloadSource,
      });
      setStatus(res);
      onStatusChangeRef.current?.(res);
      if (res.health?.ready) {
        toast.success('内置 Qwen3-ASR 服务已就绪');
      } else {
        toast.success('已启动内置 Qwen3-ASR 服务，正在加载模型到显存…');
      }
    } catch (err: unknown) {
      const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      setActionLoading(null);
    }
  };

  const handleStopServer = async () => {
    setActionLoading('stop');
    try {
      const targetEndpoint = endpoint.trim() || DEFAULT_QWEN_ASR_ENDPOINT;
      await invoke('stop_qwen_asr_server_command', { endpoint: targetEndpoint });
      toast.info('已停止内置 Qwen3-ASR 服务');
      await refreshStatus({ endpoint: targetEndpoint, silent: true });
    } catch (err: unknown) {
      const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      toast.error(msg);
      await refreshStatus({ silent: true });
    } finally {
      setActionLoading(null);
    }
  };

  const handleDeleteModel = async () => {
    setActionLoading('delete');
    try {
      await invoke('delete_qwen_asr_model_command');
      toast.success('已清理本地 Qwen3-ASR 模型缓存');
      await refreshStatus({ silent: true });
    } catch (err: unknown) {
      const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      setActionLoading(null);
    }
  };

  const isBusy = Boolean(status?.busy_action);
  const isRunning = Boolean(status?.managed_running || status?.health?.ready || status?.health?.loading);
  const isReady = Boolean(status?.health?.ready);
  const isLoadingModel = Boolean(
    status?.health?.loading || (status?.managed_running && !isReady && !hasHealthError)
  );
  const isInitialChecking = status === null && refreshing;

  return (
    <div className="pt-4 border-t border-border space-y-4">
      {/* Status Overview Badges */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
          <div className="text-[11px] text-muted-foreground">运行环境</div>
          <div className="mt-0.5 text-xs font-medium flex items-center gap-1.5">
            {isInitialChecking ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground shrink-0" />
                <span className="text-muted-foreground">检测中…</span>
              </>
            ) : status?.venv_ready ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span className="text-emerald-700 dark:text-emerald-400">依赖已就绪</span>
              </>
            ) : status?.python_available ? (
              <span className="text-amber-700 dark:text-amber-400">
                待初始化（{status.python_version}）
              </span>
            ) : (
              <>
                <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                <span className="text-red-600 dark:text-red-400">未检测到 Python 3</span>
              </>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
          <div className="text-[11px] text-muted-foreground">本地模型</div>
          <div className="mt-0.5 text-xs font-medium flex items-center gap-1.5">
            {isInitialChecking ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground shrink-0" />
                <span className="text-muted-foreground">检测中…</span>
              </>
            ) : status?.model_downloaded ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span className="text-emerald-700 dark:text-emerald-400">
                  已下载{status.model_size_mb > 0 ? `（${status.model_size_mb} MB）` : ''}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">尚未下载</span>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
          <div className="text-[11px] text-muted-foreground">服务状态</div>
          <div className="mt-0.5 text-xs font-medium flex items-center gap-1.5">
            {isInitialChecking ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground shrink-0" />
                <span className="text-muted-foreground">检测中…</span>
              </>
            ) : isReady ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span className="text-emerald-700 dark:text-emerald-400">
                  运行中（{status?.health?.device || 'ready'}）
                </span>
              </>
            ) : hasHealthError ? (
              <>
                <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                <span className="text-red-600 dark:text-red-400">模型加载失败</span>
              </>
            ) : isLoadingModel ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500 shrink-0" />
                <span className="text-blue-600 dark:text-blue-400">正在加载模型…</span>
              </>
            ) : (
              <span className="text-muted-foreground">未启动</span>
            )}
          </div>
        </div>
      </div>

      {/* Model & Source Selection */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
        <div>
          <Label className="block text-xs font-medium text-muted-foreground mb-1.5">
            选择模型版本
          </Label>
          <Select value={modelId} onValueChange={handleModelChange} disabled={isBusy || isRunning}>
            <SelectTrigger>
              <SelectValue placeholder="选择 Qwen3-ASR 模型" />
            </SelectTrigger>
            <SelectContent>
              {QWEN_ASR_MODEL_OPTIONS.map((opt) => (
                <SelectItem key={opt.id} value={opt.id}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-[11px] text-muted-foreground mt-1">
            {QWEN_ASR_MODEL_OPTIONS.find((o) => o.id === modelId)?.sizeHint}
          </p>
        </div>

        <div>
          <Label className="block text-xs font-medium text-muted-foreground mb-1.5">
            模型下载源
          </Label>
          <Select
            value={downloadSource}
            onValueChange={(v) => handleSourceChange(v as QwenAsrDownloadSource)}
            disabled={isBusy}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="modelscope">ModelScope（国内加速推荐）</SelectItem>
              <SelectItem value="huggingface">HuggingFace（海外源）</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant={status?.venv_ready && status?.model_downloaded ? 'outline' : 'default'}
          size="sm"
          onClick={handleSetupAndDownload}
          disabled={isBusy || isRunning}
          className={
            status?.venv_ready && status?.model_downloaded
              ? ''
              : 'bg-blue-600 hover:bg-blue-700 text-white'
          }
        >
          {isBusy ? (
            <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
          ) : (
            <Download className="w-4 h-4 mr-1.5" />
          )}
          {isBusy
            ? status?.busy_action === 'downloading_model'
              ? '正在下载模型…'
              : '正在安装依赖…'
            : status?.venv_ready && status?.model_downloaded
              ? '检查/更新模型'
              : status?.venv_ready
                ? '下载模型'
                : '一键初始化环境并下载模型'}
        </Button>

        {!isRunning ? (
          <Button
            type="button"
            size="sm"
            onClick={handleStartServer}
            disabled={isBusy || !status?.venv_ready || actionLoading !== null}
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {actionLoading === 'start' ? (
              <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
            ) : (
              <Play className="w-4 h-4 mr-1.5" />
            )}
            启动服务
          </Button>
        ) : (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={handleStopServer}
            disabled={actionLoading !== null}
          >
            {actionLoading === 'stop' ? (
              <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
            ) : (
              <Square className="w-4 h-4 mr-1.5" />
            )}
            停止服务
          </Button>
        )}

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void refreshStatus()}
          disabled={refreshing}
        >
          <RefreshCw className={`w-4 h-4 mr-1.5 ${refreshing ? 'animate-spin' : ''}`} />
          刷新状态
        </Button>

        {status?.model_downloaded && !isBusy && !isRunning && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDeleteModel}
            disabled={actionLoading !== null}
            className="text-muted-foreground hover:text-red-600"
          >
            <Trash2 className="w-4 h-4 mr-1.5" />
            清理模型缓存
          </Button>
        )}

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setShowLogs((v) => !v)}
          className="text-muted-foreground ml-auto"
        >
          <Terminal className="w-4 h-4 mr-1.5" />
          {showLogs ? '收起日志' : '查看日志'}
        </Button>
      </div>

      {/* Live Status Message / Error Banner */}
      {(status?.status_message || status?.last_error) && (
        <div
          className={`rounded-lg border px-3 py-2 text-xs break-words ${
            status?.last_error
              ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
              : 'border-blue-500/25 bg-blue-500/10 text-blue-700 dark:text-blue-300'
          }`}
        >
          {status.last_error || status.status_message}
        </div>
      )}

      {/* Live Logs */}
      {showLogs && (
        <div
          ref={logBoxRef}
          className="rounded-lg border border-border bg-zinc-950 text-zinc-200 p-3 font-mono text-[11px] leading-relaxed max-h-44 overflow-y-auto whitespace-pre-wrap"
        >
          {status?.recent_logs && status.recent_logs.length > 0
            ? status.recent_logs.join('\n')
            : '暂无运行日志。点击“一键初始化环境并下载模型”或“启动服务”后将在此实时输出。'}
        </div>
      )}

      {/* Service Endpoint Config */}
      <div className="max-w-xl">
        <Label className="block text-xs font-medium text-muted-foreground mb-1.5">
          本地服务监听地址（程序退出时会自动停止托管服务）
        </Label>
        <Input
          type="text"
          value={endpoint}
          onChange={(e) => handleEndpointChange(e.target.value)}
          placeholder={DEFAULT_QWEN_ASR_ENDPOINT}
          disabled={isRunning}
          className="h-8 text-xs"
        />
      </div>
    </div>
  );
}
