import React, { useState, useEffect } from 'react';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { FolderOpen, FolderCog, RotateCcw, Loader2, Disc3, Headphones, Info, AlertTriangle } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { DeviceSelection, SelectedDevices } from '@/components/DeviceSelection';
import { cachedDeviceLabel } from '@/lib/audioDevices';
import { toast } from 'sonner';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { useConfig } from '@/contexts/ConfigContext';
import { recordingAnnouncementOptions } from '@/lib/recording-announcement';

type AnnouncementKey = (typeof recordingAnnouncementOptions)[number]['key'];

export interface RecordingPreferences {
  device_selection_version: [number, number];
  save_folder: string;
  auto_save: boolean;
  file_format: string;
  preferred_mic_device: string | null;
  preferred_system_device: string | null;
}

interface RecordingSettingsProps {
  onSave?: (preferences: RecordingPreferences) => void;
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

export function RecordingSettings({ onSave }: RecordingSettingsProps) {
  const [preferences, setPreferences] = useState<RecordingPreferences>({
    save_folder: '',
    auto_save: true,
    file_format: 'mp4',
    device_selection_version: [1, 1],
    preferred_mic_device: null,
    preferred_system_device: null
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showRecordingNotification, setShowRecordingNotification] = useState(true);
  const [autoTranscribeAfterRecording, setAutoTranscribeAfterRecording] = useState(true);
  const [savingAutoTranscribe, setSavingAutoTranscribe] = useState(false);
  const [announcements, setAnnouncements] = useState<Record<AnnouncementKey, boolean> | null>(null);
  const [savingAnnouncement, setSavingAnnouncement] = useState(false);
  const [isChoosingFolder, setIsChoosingFolder] = useState(false);
  const { isRecording } = useRecordingState();
  const { setSelectedDevices } = useConfig();

  // Load recording preferences on component mount
  useEffect(() => {
    const loadPreferences = async () => {
      try {
        const prefs = await invoke<RecordingPreferences>('get_recording_preferences');
        setPreferences(prefs);
      } catch (error) {
        console.error('Failed to load recording preferences:', error);
        toast.error('无法加载录音偏好', { description: String(error) });
        // If loading fails, get default folder path
        try {
          const defaultPath = await invoke<string>('get_default_recordings_folder_path');
          setPreferences(prev => ({ ...prev, save_folder: defaultPath }));
        } catch (defaultError) {
          console.error('Failed to get default folder path:', defaultError);
        }
      } finally {
        setLoading(false);
      }
    };

    loadPreferences();
  }, []);

  // Load recording feedback preferences
  useEffect(() => {
    const loadFeedbackPreferences = async () => {
      try {
        const { Store } = await import('@tauri-apps/plugin-store');
        const store = await Store.load('preferences.json');
        const [show, autoTranscribe, start, end] = await Promise.all([
          store.get<boolean>('show_recording_notification'),
          store.get<boolean>('auto_transcribe_after_recording'),
          store.get<boolean>('announce_recording_start'),
          store.get<boolean>('announce_recording_end'),
        ]);
        setShowRecordingNotification(show ?? true);
        setAutoTranscribeAfterRecording(autoTranscribe !== false);
        setAnnouncements({ announce_recording_start: start !== false, announce_recording_end: end !== false });
      } catch (error) {
        console.error('Failed to load recording feedback preferences:', error);
      }
    };
    loadFeedbackPreferences();
  }, []);

  const handleAutoSaveToggle = async (enabled: boolean) => {
    const newPreferences = { ...preferences, auto_save: enabled };
    setPreferences(newPreferences);
    await savePreferences(newPreferences);
  };

  const handleAutoTranscribeToggle = async (enabled: boolean) => {
    setSavingAutoTranscribe(true);
    try {
      const { Store } = await import('@tauri-apps/plugin-store');
      const store = await Store.load('preferences.json');
      const previous = await store.get<boolean>('auto_transcribe_after_recording');
      await store.set('auto_transcribe_after_recording', enabled);
      try {
        await store.save();
      } catch (error) {
        if (previous === undefined) await store.delete('auto_transcribe_after_recording');
        else await store.set('auto_transcribe_after_recording', previous);
        throw error;
      }
      setAutoTranscribeAfterRecording(enabled);
      toast.success('偏好已保存');
    } catch (error) {
      console.error('Failed to save auto transcribe preference:', error);
      toast.error('保存偏好失败');
    } finally {
      setSavingAutoTranscribe(false);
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
      preferred_system_device: devices.systemDevice
    };
    setPreferences(newPreferences);
    // Sync the in-memory selection ConfigContext exposes to the start path.
    // Without this, the picker only writes to disk (loaded into context once at
    // app mount), so a newly-chosen mic isn't honored until the next launch —
    // start keeps sending the stale launch-time device.
    setSelectedDevices(devices);
    await savePreferences(newPreferences);
  };

  const handleChooseFolder = async () => {
    if (isRecording) return;
    setIsChoosingFolder(true);
    try {
      const selected = await invoke<string | null>('select_recording_folder');
      if (!selected) return; // 用户取消了选择

      const newPreferences = { ...preferences, save_folder: selected };
      setPreferences(newPreferences);
      const report = await invoke<RecordingMigrationReport>('set_recording_preferences', {
        preferences: newPreferences,
      });
      const saved = await invoke<RecordingPreferences>('get_recording_preferences');
      setPreferences(saved);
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
      setPreferences(saved);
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
      setAnnouncements(current => current && { ...current, [key]: enabled });
      toast.success('偏好已保存');
    } catch (error) {
      console.error('Failed to save recording announcement preference:', error);
      toast.error('保存偏好失败');
    } finally {
      setSavingAnnouncement(false);
    }
  };

  const savePreferences = async (prefs: RecordingPreferences) => {
    setSaving(true);
    try {
      await invoke('set_recording_preferences', { preferences: prefs });
      const saved = await invoke<RecordingPreferences>('get_recording_preferences');
      setPreferences(saved);
      setSelectedDevices({ micDevice: saved.preferred_mic_device, systemDevice: saved.preferred_system_device });
      onSave?.(saved);

      // Show success toast with device details
      const micDevice = prefs.preferred_mic_device ? cachedDeviceLabel(prefs.preferred_mic_device) : '默认';
      const systemDevice = prefs.preferred_system_device ? cachedDeviceLabel(prefs.preferred_system_device) : '默认';
      toast.success("设备偏好已保存", {
        description: `麦克风：${micDevice}，系统音频：${systemDevice}`
      });
    } catch (error) {
      console.error('Failed to save recording preferences:', error);
      toast.error("保存设备偏好失败", {
        description: error instanceof Error ? error.message : String(error)
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-44 bg-card border border-border rounded-xl"></div>
        <div className="h-56 bg-card border border-border rounded-xl"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Recording Storage & Notification Card */}
      <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
        <div className="flex items-start gap-3.5 mb-5">
          <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0 mt-0.5">
            <Disc3 className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground">录音保存与提示</h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              配置会议录音文件的自动保存路径、格式与开始提示。
            </p>
          </div>
        </div>

        <div className="space-y-4">
          {/* Auto Save Toggle */}
          <div className="flex items-center justify-between gap-4 p-4 border border-border rounded-lg bg-muted/50">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-foreground">保存录音文件</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                录音期间不实时转录，结束后自动保存混合音频并出现在会议笔记中
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className={`text-xs font-medium ${preferences.auto_save ? 'text-blue-600 dark:text-blue-400' : 'text-muted-foreground'}`}>
                {preferences.auto_save ? '已开启' : '已关闭'}
              </span>
              <Switch
                checked={preferences.auto_save}
                onCheckedChange={handleAutoSaveToggle}
                disabled={saving}
              />
            </div>
          </div>

          {/* Folder Location & Post-Recording Auto Transcribe - Only shown when auto_save is enabled */}
          {preferences.auto_save && (
            <div className="space-y-3">
              {/* Auto Transcribe After Recording Toggle */}
              <div className="flex items-center justify-between gap-4 p-4 border border-border rounded-lg bg-muted/50">
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-foreground">录音结束后自动转录</div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    关闭后仅保存录音文件到会议笔记，可在会议详情中随时播放或手动选择模型转录
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className={`text-xs font-medium ${autoTranscribeAfterRecording ? 'text-blue-600 dark:text-blue-400' : 'text-muted-foreground'}`}>
                    {autoTranscribeAfterRecording ? '已开启' : '已关闭'}
                  </span>
                  <Switch
                    checked={autoTranscribeAfterRecording}
                    onCheckedChange={enabled => void handleAutoTranscribeToggle(enabled)}
                    disabled={savingAutoTranscribe}
                  />
                </div>
              </div>

              <div className="p-4 border border-border rounded-lg bg-muted/70">
                <div className="text-sm font-medium text-foreground mb-2">保存位置</div>
                <div className="text-xs text-muted-foreground mb-3 break-all font-mono bg-background/70 dark:bg-background/60 border border-border/80 rounded-md px-3 py-2">
                  {preferences.save_folder || '默认目录'}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleOpenFolder}
                  >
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
                    <strong>文件格式：</strong>{preferences.file_format.toUpperCase()} 音频文件
                  </div>
                  <div className="opacity-90">
                    命名规则：Meeting-yyyyMMddHHmmss.{preferences.file_format}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Info when auto_save is disabled */}
          {!preferences.auto_save && (
            <div className="flex items-start gap-2.5 p-3.5 border border-amber-500/30 rounded-lg bg-amber-500/10">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-800 dark:text-amber-300">
                已关闭保存录音文件。转录模型可用时，将在录音期间实时转录。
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
              <span className={`text-xs font-medium ${showRecordingNotification ? 'text-blue-600 dark:text-blue-400' : 'text-muted-foreground'}`}>
                {showRecordingNotification ? '已开启' : '已关闭'}
              </span>
              <Switch
                checked={showRecordingNotification}
                onCheckedChange={handleNotificationToggle}
              />
            </div>
          </div>
          {recordingAnnouncementOptions.map(({ key, label }) => (
            <div key={key} className="flex items-center justify-between gap-4 p-4 border border-border rounded-lg bg-muted/50">
              <label htmlFor={key} className="text-sm font-medium text-foreground">{label}</label>
              <Switch
                id={key}
                checked={announcements?.[key] ?? true}
                disabled={!announcements || savingAnnouncement}
                onCheckedChange={enabled => void handleAnnouncementToggle(key, enabled)}
              />
            </div>
          ))}
        </div>
      </div>

      {/* Device Preferences Card */}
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
              systemDevice: preferences.preferred_system_device
            }}
            onDeviceChange={handleDeviceChange}
            disabled={saving || isRecording}
          />
        </div>
      </div>
    </div>
  );
}