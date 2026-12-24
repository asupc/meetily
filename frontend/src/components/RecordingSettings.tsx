import React, { useState, useEffect, useMemo } from 'react';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import {
  FolderOpen,
  FolderCog,
  RotateCcw,
  Loader2,
  Disc3,
  Headphones,
  Info,
  AlertTriangle,
  Radio,
  Sparkles,
  FileText,
  Workflow,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { DeviceSelection, SelectedDevices } from '@/components/DeviceSelection';
import { cachedDeviceLabel } from '@/lib/audioDevices';
import { toast } from 'sonner';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { useConfig } from '@/contexts/ConfigContext';
import { formatSummaryProviderLabel } from '@/services/configService';
import { recordingAnnouncementOptions } from '@/lib/recording-announcement';
import {
  DEFAULT_TERMINOLOGY_PREFERENCES,
  TERMINOLOGY_PREFS_UPDATED_EVENT,
  TerminologyPreferences,
  buildEffectiveVocabulary,
  loadTerminologyPreferences,
  saveTerminologyPreferences,
} from '@/lib/terminology-preferences';
import {
  DEFAULT_WORKFLOW_PREFERENCES,
  WORKFLOW_PREFS_UPDATED_EVENT,
  WorkflowPreferences,
  loadWorkflowPreferences,
  saveWorkflowPreferences,
} from '@/lib/workflow-preferences';
import {
  loadQwenAsrPreferences,
  type QwenAsrHealth,
} from '@/lib/qwen-asr-preferences';

type AnnouncementKey = (typeof recordingAnnouncementOptions)[number]['key'];

export interface RecordingPreferences {
  device_selection_version: [number, number];
  save_folder: string;
  auto_save: boolean;
  live_transcription: boolean;
  file_format: string;
  preferred_mic_device: string | null;
  preferred_system_device: string | null;
}

interface RecordingSettingsProps {
  onSave?: (preferences: RecordingPreferences) => void;
  onNavigateTab?: (tabValue: string) => void;
}

interface RecordingMigrationReport {
  moved: number;
  skipped: string[];
  failed: string[];
}

/** 目录切换后的迁移结果提示。 */
function notifyMigrationResult(report: RecordingMigrationReport | undefined, folder: string) {
  if (!report) {
    toast.success('录音目录已更新', { description: folder });
    return;
  }

  const details = [
    report.moved > 0 ? `已迁移 ${report.moved} 个会议文件夹` : null,
    report.skipped.length > 0 ? `跳过 ${report.skipped.length} 个（目标目录已存在）` : null,
    report.failed.length > 0 ? `失败 ${report.failed.length} 个` : null,
  ].filter(Boolean).join('，');

  if (report.failed.length > 0) {
    toast.warning('录音目录已更新，部分数据未迁移', {
      description: `${folder}（${details}：${report.failed.join('；')}）`,
      duration: 10000,
    });
  } else {
    toast.success('录音目录已更新', {
      description: details ? `${folder}（${details}）` : folder,
    });
  }
}

export function RecordingSettings({ onSave, onNavigateTab }: RecordingSettingsProps) {
  const [preferences, setPreferences] = useState<RecordingPreferences>({
    save_folder: '',
    auto_save: true,
    live_transcription: false,
    file_format: 'mp4',
    device_selection_version: [1, 1],
    preferred_mic_device: null,
    preferred_system_device: null,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showRecordingNotification, setShowRecordingNotification] = useState(true);
  const [workflowPrefs, setWorkflowPrefs] = useState<WorkflowPreferences>(
    DEFAULT_WORKFLOW_PREFERENCES
  );
  const [savingWorkflowKey, setSavingWorkflowKey] = useState<string | null>(null);
  const [termPrefs, setTermPrefs] = useState<TerminologyPreferences>(
    DEFAULT_TERMINOLOGY_PREFERENCES
  );
  const [savingProofread, setSavingProofread] = useState(false);
  const [announcements, setAnnouncements] = useState<Record<AnnouncementKey, boolean> | null>(null);
  const [savingAnnouncement, setSavingAnnouncement] = useState(false);
  const [isChoosingFolder, setIsChoosingFolder] = useState(false);
  const [qwenHealth, setQwenHealth] = useState<QwenAsrHealth | null>(null);
  const [checkingQwen, setCheckingQwen] = useState(false);

  const { isRecording } = useRecordingState();
  const { setSelectedDevices, transcriptModelConfig, modelConfig } = useConfig();

  const qwenPrefs = useMemo(() => loadQwenAsrPreferences(), []);
  const isUsingQwenAsr =
    transcriptModelConfig.provider === 'qwen_asr' ||
    (transcriptModelConfig.provider !== 'localWhisper' && qwenPrefs.preferredEngine === 'qwen_asr') ||
    qwenPrefs.preferredEngine === 'qwen_asr';

  const activeEngineLabel = isUsingQwenAsr
    ? `本地 Qwen3-ASR (${(qwenPrefs.modelId.split('/').pop() || 'Qwen3-ASR-1.7B')})`
    : `本地 Whisper${transcriptModelConfig.model ? ` (${transcriptModelConfig.model})` : ''}`;

  const { vocabulary } = useMemo(() => buildEffectiveVocabulary(termPrefs), [termPrefs]);

  // Load recording preferences on component mount
  useEffect(() => {
    const loadPreferences = async () => {
      try {
        const prefs = await invoke<RecordingPreferences>('get_recording_preferences');
        setPreferences({
          ...prefs,
          live_transcription: Boolean(prefs.live_transcription),
        });
      } catch (error) {
        console.error('Failed to load recording preferences:', error);
        toast.error('无法加载录音偏好', { description: String(error) });
        try {
          const defaultPath = await invoke<string>('get_default_recordings_folder_path');
          setPreferences((prev) => ({ ...prev, save_folder: defaultPath }));
        } catch (defaultError) {
          console.error('Failed to get default folder path:', defaultError);
        }
      } finally {
        setLoading(false);
      }
    };

    loadPreferences();
  }, []);

  // Load workflow, terminology, and recording feedback preferences
  useEffect(() => {
    const loadAuxiliaryPreferences = async () => {
      try {
        const [wf, term, store] = await Promise.all([
          loadWorkflowPreferences(),
          loadTerminologyPreferences(),
          import('@tauri-apps/plugin-store').then(({ Store }) => Store.load('preferences.json')),
        ]);
        setWorkflowPrefs(wf);
        setTermPrefs(term);

        const [show, start, end] = await Promise.all([
          store.get<boolean>('show_recording_notification'),
          store.get<boolean>('announce_recording_start'),
          store.get<boolean>('announce_recording_end'),
        ]);
        setShowRecordingNotification(show ?? true);
        setAnnouncements({
          announce_recording_start: start !== false,
          announce_recording_end: end !== false,
        });
      } catch (error) {
        console.error('Failed to load recording auxiliary preferences:', error);
      }
    };

    void loadAuxiliaryPreferences();

    const handleWorkflowSync = (event: Event) => {
      const custom = event as CustomEvent<WorkflowPreferences>;
      if (custom.detail) setWorkflowPrefs(custom.detail);
    };
    const handleTermSync = (event: Event) => {
      const custom = event as CustomEvent<TerminologyPreferences>;
      if (custom.detail) setTermPrefs(custom.detail);
    };

    if (typeof window !== 'undefined') {
      window.addEventListener(WORKFLOW_PREFS_UPDATED_EVENT, handleWorkflowSync);
      window.addEventListener(TERMINOLOGY_PREFS_UPDATED_EVENT, handleTermSync);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener(WORKFLOW_PREFS_UPDATED_EVENT, handleWorkflowSync);
        window.removeEventListener(TERMINOLOGY_PREFS_UPDATED_EVENT, handleTermSync);
      }
    };
  }, []);

  // Probe local Qwen3-ASR readiness when Qwen3-ASR is the active engine
  useEffect(() => {
    if (!isUsingQwenAsr) return;
    let cancelled = false;
    setCheckingQwen(true);
    invoke<QwenAsrHealth>('check_qwen_asr_health_command', {
      endpoint: qwenPrefs.endpoint,
    })
      .then((health) => {
        if (!cancelled) setQwenHealth(health);
      })
      .catch(() => {
        if (!cancelled) setQwenHealth(null);
      })
      .finally(() => {
        if (!cancelled) setCheckingQwen(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isUsingQwenAsr, qwenPrefs.endpoint]);

  const persistRecordingPreferences = async (
    prefs: RecordingPreferences,
    toastTitle: string,
    toastDescription?: string
  ) => {
    setSaving(true);
    try {
      await invoke('set_recording_preferences', { preferences: prefs });
      const saved = await invoke<RecordingPreferences>('get_recording_preferences');
      setPreferences({
        ...saved,
        live_transcription: Boolean(saved.live_transcription),
      });
      setSelectedDevices({
        micDevice: saved.preferred_mic_device,
        systemDevice: saved.preferred_system_device,
      });
      onSave?.(saved);
      toast.success(toastTitle, toastDescription ? { description: toastDescription } : undefined);
    } catch (error) {
      console.error('Failed to save recording preferences:', error);
      toast.error('保存设置失败', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleLiveTranscriptionToggle = async (enabled: boolean) => {
    const nextPreferences: RecordingPreferences = {
      ...preferences,
      live_transcription: enabled,
    };
    setPreferences(nextPreferences);
    await persistRecordingPreferences(
      nextPreferences,
      enabled ? '已开启录音时实时转录' : '已切换为纯录音模式',
      enabled
        ? `录音期间将使用 ${activeEngineLabel} 实时转文字`
        : '录音期间不再实时转文字，系统资源占用更低'
    );
  };

  const handleAutoSaveToggle = async (enabled: boolean) => {
    const nextPreferences: RecordingPreferences = { ...preferences, auto_save: enabled };
    setPreferences(nextPreferences);
    await persistRecordingPreferences(
      nextPreferences,
      enabled ? '已开启保存录音文件' : '已关闭保存录音文件'
    );
  };

  const handleWorkflowToggle = async (
    key: 'autoTranscribeAfterRecording' | 'autoGenerateSummaryAfterTranscription',
    enabled: boolean
  ) => {
    setSavingWorkflowKey(key);
    try {
      const updated = await saveWorkflowPreferences({ [key]: enabled });
      setWorkflowPrefs(updated);
      toast.success('工作流偏好已保存');
    } catch (error) {
      console.error(`Failed to save ${key}:`, error);
      toast.error('保存偏好失败');
    } finally {
      setSavingWorkflowKey(null);
    }
  };

  const handleAutoProofreadToggle = async (enabled: boolean) => {
    setSavingProofread(true);
    try {
      const next: TerminologyPreferences = {
        ...termPrefs,
        autoProofreadAfterTranscription: enabled,
      };
      await saveTerminologyPreferences(next);
      setTermPrefs(next);
      toast.success(enabled ? '已开启转录后自动术语校准' : '已关闭转录后自动术语校准');
    } catch (error) {
      console.error('Failed to save auto proofread preference:', error);
      toast.error('保存偏好失败');
    } finally {
      setSavingProofread(false);
    }
  };

  const handleDeviceChange = async (devices: SelectedDevices) => {
    const newPreferences: RecordingPreferences = {
      ...preferences,
      device_selection_version: [
        devices.micDevice !== preferences.preferred_mic_device ? 1 : preferences.device_selection_version[0],
        devices.systemDevice !== preferences.preferred_system_device ? 1 : preferences.device_selection_version[1],
      ],
      preferred_mic_device: devices.micDevice,
      preferred_system_device: devices.systemDevice,
    };
    setPreferences(newPreferences);
    setSelectedDevices(devices);
    const micDevice = newPreferences.preferred_mic_device
      ? cachedDeviceLabel(newPreferences.preferred_mic_device)
      : '默认';
    const systemDevice = newPreferences.preferred_system_device
      ? cachedDeviceLabel(newPreferences.preferred_system_device)
      : '默认';
    await persistRecordingPreferences(
      newPreferences,
      '设备偏好已保存',
      `麦克风：${micDevice}，系统音频：${systemDevice}`
    );
  };

  const handleChooseFolder = async () => {
    if (isRecording) return;
    setIsChoosingFolder(true);
    try {
      const selected = await invoke<string | null>('select_recording_folder');
      if (!selected) return;

      const newPreferences = { ...preferences, save_folder: selected };
      setPreferences(newPreferences);
      const report = await invoke<RecordingMigrationReport>('set_recording_preferences', {
        preferences: newPreferences,
      });
      const saved = await invoke<RecordingPreferences>('get_recording_preferences');
      setPreferences({
        ...saved,
        live_transcription: Boolean(saved.live_transcription),
      });
      onSave?.(saved);
      notifyMigrationResult(report, saved.save_folder || selected);
    } catch (error) {
      console.error('Failed to change recordings folder:', error);
      toast.error('更改录音目录失败', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setIsChoosingFolder(false);
    }
  };

  const handleResetFolder = async () => {
    if (isRecording) return;
    setSaving(true);
    try {
      const defaultPath = await invoke<string>('get_default_recordings_folder_path');
      const newPreferences = { ...preferences, save_folder: defaultPath };
      setPreferences(newPreferences);
      const report = await invoke<RecordingMigrationReport>('set_recording_preferences', {
        preferences: newPreferences,
      });
      const saved = await invoke<RecordingPreferences>('get_recording_preferences');
      setPreferences({
        ...saved,
        live_transcription: Boolean(saved.live_transcription),
      });
      onSave?.(saved);
      notifyMigrationResult(report, saved.save_folder || defaultPath);
    } catch (error) {
      console.error('Failed to reset recordings folder:', error);
      toast.error('恢复默认目录失败', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleOpenFolder = async () => {
    try {
      await invoke('open_recordings_folder');
    } catch (error) {
      console.error('Failed to open recordings folder:', error);
    }
  };

  const handleNotificationToggle = async (enabled: boolean) => {
    try {
      setShowRecordingNotification(enabled);
      const { Store } = await import('@tauri-apps/plugin-store');
      const store = await Store.load('preferences.json');
      await store.set('show_recording_notification', enabled);
      await store.save();
      toast.success('偏好已保存');
    } catch (error) {
      console.error('Failed to save notification preference:', error);
      toast.error('保存偏好失败');
    }
  };

  const handleAnnouncementToggle = async (key: AnnouncementKey, enabled: boolean) => {
    setSavingAnnouncement(true);
    try {
      const { Store } = await import('@tauri-apps/plugin-store');
      const store = await Store.load('preferences.json');
      const previous = await store.get<boolean>(key);
      await store.set(key, enabled);
      try {
        await store.save();
      } catch (error) {
        if (previous === undefined) await store.delete(key);
        else await store.set(key, previous);
        throw error;
      }
      setAnnouncements((current) => current && { ...current, [key]: enabled });
      toast.success('偏好已保存');
    } catch (error) {
      console.error('Failed to save recording announcement preference:', error);
      toast.error('保存偏好失败');
    } finally {
      setSavingAnnouncement(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-60 bg-card border border-border rounded-xl"></div>
        <div className="h-44 bg-card border border-border rounded-xl"></div>
        <div className="h-56 bg-card border border-border rounded-xl"></div>
      </div>
    );
  }

  // Compute pipeline step states for the visual workflow summary bar
  const transcriptionStageLabel = preferences.live_transcription
    ? '实时转录'
    : workflowPrefs.autoTranscribeAfterRecording
      ? '结束后自动转录'
      : '手动转录';
  const hasAutoTranscriptionStep =
    preferences.live_transcription || workflowPrefs.autoTranscribeAfterRecording;
  const hasSummaryModelConfigured = Boolean(modelConfig?.provider && modelConfig?.model);

  return (
    <div className="space-y-6">
      {/* Card 1: Recording & Post-Recording Automation Pipeline */}
      <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
        <div className="flex items-start gap-3.5 mb-5">
          <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0 mt-0.5">
            <Workflow className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground">录音与转录自动化流程</h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              自由组合实时转录、录音后自动转录、术语校准与摘要生成，打造适合自己的会议工作流。
            </p>
          </div>
        </div>

        {/* Visual Pipeline Overview */}
        <div className="mb-5 p-3.5 rounded-lg border border-border bg-muted/40 flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-500/15 border border-blue-500/30 text-blue-700 dark:text-blue-300 font-medium">
            <Disc3 className="w-3.5 h-3.5" />
            1. 会议录音
          </span>
          <ArrowRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium ${
              hasAutoTranscriptionStep
                ? 'bg-blue-500/15 border-blue-500/30 text-blue-700 dark:text-blue-300'
                : 'bg-background border-border text-muted-foreground'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            2. {transcriptionStageLabel}
          </span>
          <ArrowRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium ${
              termPrefs.autoProofreadAfterTranscription
                ? 'bg-purple-500/15 border-purple-500/30 text-purple-700 dark:text-purple-300'
                : 'bg-background border-border text-muted-foreground'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            3. {termPrefs.autoProofreadAfterTranscription ? '自动术语校准' : '跳过校准'}
          </span>
          <ArrowRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium ${
              workflowPrefs.autoGenerateSummaryAfterTranscription
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-background border-border text-muted-foreground'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            4. {workflowPrefs.autoGenerateSummaryAfterTranscription ? '自动生成摘要' : '手动生成摘要'}
          </span>
        </div>

        <div className="space-y-3.5">
          {/* Toggle 1: Live Transcription */}
          <div className="p-4 border border-border rounded-lg bg-muted/50 space-y-2.5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-foreground">录音时实时转录</span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-background border border-border text-muted-foreground">
                    引擎：{activeEngineLabel}
                  </span>
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  录音期间边录边转文字，实时显示字幕并注入会议主题与行业术语上下文；开启后仍可同时保存完整录音文件
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span
                  className={`text-xs font-medium ${
                    preferences.live_transcription
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-muted-foreground'
                  }`}
                >
                  {preferences.live_transcription ? '已开启' : '已关闭'}
                </span>
                <Switch
                  checked={preferences.live_transcription}
                  onCheckedChange={handleLiveTranscriptionToggle}
                  disabled={saving || isRecording}
                />
              </div>
            </div>

            {preferences.live_transcription && isUsingQwenAsr && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/70 text-xs">
                {checkingQwen ? (
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    正在检测本地 Qwen3-ASR 服务状态…
                  </span>
                ) : qwenHealth?.ready ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    本地 Qwen3-ASR 服务已就绪（{qwenHealth.device}），开始录音即可实时转录
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    {qwenHealth?.loading
                      ? 'Qwen3-ASR 模型正在加载中，加载完成前录音会自动回退为纯录音模式'
                      : '本地 Qwen3-ASR 服务尚未启动；未启动时开始录音将自动回退为纯录音模式'}
                  </span>
                )}
                {onNavigateTab && !qwenHealth?.ready && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    onClick={() => onNavigateTab('Transcriptionmodels')}
                  >
                    <ExternalLink className="w-3 h-3 mr-1" />
                    前往启动服务
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Toggle 2: Auto Transcribe After Recording */}
          <div className="flex items-center justify-between gap-4 p-4 border border-border rounded-lg bg-muted/50">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium text-foreground">录音结束后自动转录</span>
                {preferences.live_transcription && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-muted border border-border text-muted-foreground">
                    仅纯录音模式生效
                  </span>
                )}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">
                {preferences.live_transcription
                  ? '当前已开启实时转录，录音期间会同步出字；关闭实时转录后，此开关决定结束录音时是否自动用当前引擎离线转录'
                  : `停止录音后立即使用 ${activeEngineLabel} 自动转录音频，并携带本次会议主题与行业术语`}
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span
                className={`text-xs font-medium ${
                  workflowPrefs.autoTranscribeAfterRecording && !preferences.live_transcription
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-muted-foreground'
                }`}
              >
                {workflowPrefs.autoTranscribeAfterRecording ? '已开启' : '已关闭'}
              </span>
              <Switch
                checked={workflowPrefs.autoTranscribeAfterRecording}
                onCheckedChange={(enabled) =>
                  void handleWorkflowToggle('autoTranscribeAfterRecording', enabled)
                }
                disabled={savingWorkflowKey === 'autoTranscribeAfterRecording'}
              />
            </div>
          </div>

          {/* Toggle 3: Auto Proofread After Transcription */}
          <div className="p-4 border border-border rounded-lg bg-muted/50 space-y-2">
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-foreground">转录完成后自动校准（行业术语）</span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-background border border-border text-muted-foreground">
                    已生效 {vocabulary.length} 个词条
                  </span>
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  实时转录、录音后自动转录或手动转录完成后，自动调用大语言模型按行业词表纠正术语、英文缩写与同音错别字
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span
                  className={`text-xs font-medium ${
                    termPrefs.autoProofreadAfterTranscription
                      ? 'text-purple-600 dark:text-purple-400'
                      : 'text-muted-foreground'
                  }`}
                >
                  {termPrefs.autoProofreadAfterTranscription ? '已开启' : '已关闭'}
                </span>
                <Switch
                  checked={termPrefs.autoProofreadAfterTranscription}
                  onCheckedChange={(enabled) => void handleAutoProofreadToggle(enabled)}
                  disabled={savingProofread}
                />
              </div>
            </div>

            {termPrefs.autoProofreadAfterTranscription && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/70 text-xs text-muted-foreground">
                <span>
                  {vocabulary.length > 0
                    ? `将使用已选 ${termPrefs.selectedIndustries.length} 个行业预设及自定义术语进行校准`
                    : '尚未配置全局行业词表；若单次会议也未填写主题或术语，将自动跳过校准'}
                </span>
                {onNavigateTab && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs text-blue-600 dark:text-blue-400"
                    onClick={() => onNavigateTab('Transcriptionmodels')}
                  >
                    编辑行业词表
                  </Button>
                )}
              </div>
            )}
          </div>

          {/* Toggle 4: Auto Generate Summary After Transcription (+ Proofread) */}
          <div className="p-4 border border-border rounded-lg bg-muted/50 space-y-2">
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-foreground">
                    转录（+校准）完成后自动生成摘要
                  </span>
                  {hasSummaryModelConfigured && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-background border border-border text-muted-foreground">
                      模型：{formatSummaryProviderLabel(modelConfig.provider)} / {modelConfig.model}
                    </span>
                  )}
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  转录完成（若已开启自动校准，则等待校准完成后）自动使用已配置的摘要模型与默认模板生成会议纪要
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span
                  className={`text-xs font-medium ${
                    workflowPrefs.autoGenerateSummaryAfterTranscription
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-muted-foreground'
                  }`}
                >
                  {workflowPrefs.autoGenerateSummaryAfterTranscription ? '已开启' : '已关闭'}
                </span>
                <Switch
                  checked={workflowPrefs.autoGenerateSummaryAfterTranscription}
                  onCheckedChange={(enabled) =>
                    void handleWorkflowToggle('autoGenerateSummaryAfterTranscription', enabled)
                  }
                  disabled={savingWorkflowKey === 'autoGenerateSummaryAfterTranscription'}
                />
              </div>
            </div>

            {workflowPrefs.autoGenerateSummaryAfterTranscription && onNavigateTab && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/70 text-xs text-muted-foreground">
                <span>
                  {hasSummaryModelConfigured
                    ? '可在「摘要」设置中调整默认摘要模板与输出语言'
                    : '尚未配置摘要模型，请先前往「摘要」设置完成配置'}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-blue-600 dark:text-blue-400"
                  onClick={() => onNavigateTab('summaryModels')}
                >
                  配置摘要模型与模板
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Card 2: Recording Storage & Notifications */}
      <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
        <div className="flex items-start gap-3.5 mb-5">
          <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0 mt-0.5">
            <Disc3 className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground">录音保存与提示</h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              配置会议录音文件的保存策略、目录路径与录音开始/结束提醒。
            </p>
          </div>
        </div>

        <div className="space-y-4">
          {/* Auto Save Toggle */}
          <div className="flex items-center justify-between gap-4 p-4 border border-border rounded-lg bg-muted/50">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-foreground">保存录音文件</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                {preferences.live_transcription
                  ? '实时转录的同时保留完整混合音频，方便事后回放校对或更换模型重转录'
                  : '纯录音模式下会自动保存混合音频到会议笔记中，避免内容丢失'}
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span
                className={`text-xs font-medium ${
                  preferences.auto_save
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-muted-foreground'
                }`}
              >
                {preferences.auto_save ? '已开启' : '已关闭'}
              </span>
              <Switch
                checked={preferences.auto_save}
                onCheckedChange={handleAutoSaveToggle}
                disabled={saving}
              />
            </div>
          </div>

          {/* Info when auto_save is disabled */}
          {!preferences.auto_save && (
            <div className="flex items-start gap-2.5 p-3.5 border border-amber-500/30 rounded-lg bg-amber-500/10">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-800 dark:text-amber-300">
                {preferences.live_transcription
                  ? '已关闭保存录音文件：本次会议仅保留实时转录文字，不落盘音频文件。'
                  : '当前未开启实时转录：为防止录音丢失，实际开始录音时仍会自动保留音频文件。'}
              </div>
            </div>
          )}

          {/* Folder Location */}
          {(preferences.auto_save || !preferences.live_transcription) && (
            <div className="space-y-3">
              <div className="p-4 border border-border rounded-lg bg-muted/70">
                <div className="text-sm font-medium text-foreground mb-2">保存位置</div>
                <div className="text-xs text-muted-foreground mb-3 break-all font-mono bg-background/70 dark:bg-background/60 border border-border/80 rounded-md px-3 py-2">
                  {preferences.save_folder || '默认目录'}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={handleOpenFolder}>
                    <FolderOpen className="w-4 h-4" />
                    打开文件夹
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleChooseFolder}
                    disabled={isRecording || isChoosingFolder || saving}
                    title={isRecording ? '录音进行中无法更改目录' : undefined}
                  >
                    {isChoosingFolder ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FolderCog className="w-4 h-4" />
                    )}
                    更改目录
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleResetFolder}
                    disabled={isRecording || saving}
                    title={isRecording ? '录音进行中无法更改目录' : undefined}
                  >
                    <RotateCcw className="w-4 h-4" />
                    恢复默认
                  </Button>
                </div>
                {isRecording && (
                  <p className="text-xs text-amber-700 dark:text-amber-300 mt-2.5">
                    录音进行中，无法更改保存目录。请先结束当前录音。
                  </p>
                )}
              </div>

              <div className="flex items-start gap-2.5 p-3.5 border border-blue-500/25 rounded-lg bg-blue-500/10">
                <Info className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                <div className="text-xs text-blue-800 dark:text-blue-300 space-y-0.5">
                  <div>
                    <strong>文件格式：</strong>
                    {preferences.file_format.toUpperCase()} 音频文件
                  </div>
                  <div className="opacity-90">
                    命名规则：Meeting-yyyyMMddHHmmss.{preferences.file_format}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Recording Notification Toggle */}
          <div className="flex items-center justify-between gap-4 p-4 border border-border rounded-lg bg-muted/50">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-foreground">录音开始通知</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                录音开始时弹窗提醒，便于及时告知参会者
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span
                className={`text-xs font-medium ${
                  showRecordingNotification
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-muted-foreground'
                }`}
              >
                {showRecordingNotification ? '已开启' : '已关闭'}
              </span>
              <Switch
                checked={showRecordingNotification}
                onCheckedChange={handleNotificationToggle}
              />
            </div>
          </div>
          {recordingAnnouncementOptions.map(({ key, label }) => (
            <div
              key={key}
              className="flex items-center justify-between gap-4 p-4 border border-border rounded-lg bg-muted/50"
            >
              <label htmlFor={key} className="text-sm font-medium text-foreground">
                {label}
              </label>
              <Switch
                id={key}
                checked={announcements?.[key] ?? true}
                disabled={!announcements || savingAnnouncement}
                onCheckedChange={(enabled) => void handleAnnouncementToggle(key, enabled)}
              />
            </div>
          ))}
        </div>
      </div>

      {/* Card 3: Device Preferences */}
      <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
        <div className="flex items-start gap-3.5 mb-5">
          <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0 mt-0.5">
            <Headphones className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-base font-semibold text-foreground">默认音频设备</h4>
            <p className="text-sm text-muted-foreground mt-0.5">
              设置录音时默认使用的麦克风与系统音频设备，开始新录音时会自动选中。
            </p>
          </div>
        </div>

        {isRecording && (
          <p
            role="status"
            aria-live="polite"
            className="text-xs text-amber-800 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 mb-4"
          >
            录音进行中无法切换设备。录音中途接入的新设备不会被自动切换，请先结束当前会议再更改设备。
          </p>
        )}

        <div className="border border-border rounded-lg p-4 bg-muted/50">
          <DeviceSelection
            selectedDevices={{
              micDevice: preferences.preferred_mic_device,
              systemDevice: preferences.preferred_system_device,
            }}
            onDeviceChange={handleDeviceChange}
            disabled={saving || isRecording}
          />
        </div>
      </div>
    </div>
  );
}
