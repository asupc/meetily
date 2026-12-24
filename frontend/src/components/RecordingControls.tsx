'use client';

import type { StopOutcome } from '@/services/recordingService';

import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';
import { useCallback, useEffect, useState, useRef } from 'react';
import { Play, Pause, Square, AlertCircle, X } from 'lucide-react';
import { ProcessRequest, SummaryResponse } from '@/types/summary';
import { listen } from '@tauri-apps/api/event';
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { t } from '@/lib/i18n';
import { isDeviceSelectionNeedsUpdate } from '@/lib/i18n/errorCodes';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import type { TranscriptionErrorPayload } from '@/services/transcriptService';

/** 格式化走带时间码 HH:MM:SS */
function formatTimecode(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

/** 分段式 LED 灯条：前段绿、中段琥珀、末段红，未点亮格为暗底 */
function SegmentLeds({ ratio, active, count = 28 }: { ratio: number; active: boolean; count?: number }) {
  return (
    <div className="flex items-center gap-[3px]" aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => {
        const threshold = (i + 1) / count;
        const lit = active && ratio >= threshold * 0.9;
        const color = i < count * 0.65 ? '#22c55e' : i < count * 0.86 ? '#f59e0b' : '#ef4444';
        return (
          <span
            key={i}
            className={`h-2.5 flex-1 rounded-[1px] transition-colors duration-75 ${lit ? '' : 'bg-foreground/[0.09]'}`}
            style={lit ? { backgroundColor: color, boxShadow: `0 0 5px ${color}55` } : undefined}
          />
        );
      })}
    </div>
  );
}

interface RecordingControlsProps {
  isRecording: boolean;
  barHeights?: string[];
  onRecordingStop: (callApi?: boolean) => void;
  onRecordingStart: () => void;
  onTranscriptReceived: (summary: SummaryResponse) => void;
  onTranscriptionError?: (message: string) => void;
  onStopInitiated?: () => void; // Called immediately when stop button is clicked
  isRecordingDisabled: boolean;
  isParentProcessing: boolean;
  /** 预检是否有可用麦克风；未传时默认视为有权限 */
  hasMicrophonePermission?: boolean;
  selectedDevices?: {
    micDevice: string | null;
    systemDevice: string | null;
  };
  meetingName?: string;
}

export const RecordingControls: React.FC<RecordingControlsProps> = ({
  isRecording,
  onRecordingStop,
  onRecordingStart,
  onTranscriptReceived,
  onTranscriptionError,
  onStopInitiated,
  isRecordingDisabled,
  isParentProcessing,
  hasMicrophonePermission = true,
  selectedDevices,
  meetingName,
}) => {
  // Use global recording state context for pause state (syncs with tray operations)
  const recordingState = useRecordingState();
  const isPaused = recordingState.isPaused;
  const isGloballyStopping = recordingState.isStopping;
  const isStartingRecording = recordingState.isStartingRecording;

  const [, setShowPlayback] = useState(false);
  const [, setRecordingPath] = useState<string | null>(null);
  const [, setTranscript] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [isPausing, setIsPausing] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const MIN_RECORDING_DURATION = 2000; // 2 seconds minimum recording time
  const [transcriptionErrors, setTranscriptionErrors] = useState(0);
  const [isValidatingModel, setIsValidatingModel] = useState(false);
  const [, setSpeechDetected] = useState(false);
  const [vadRatio, setVadRatio] = useState(0);
  const [vadActive, setVadActive] = useState(false);
  const speechPeakRef = useRef(0);
  const speechTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [liveMicLabel, setLiveMicLabel] = useState<string | null>(null);
  const [micOffline, setMicOffline] = useState(false);
  const [deviceError, setDeviceError] = useState<{ title: string, message: string } | null>(null);

  // VAD 语音活动灯衰减：只在录音中推进，静默后自动熄灭
  useEffect(() => {
    if (!isRecording || isPaused) {
      speechPeakRef.current = 0;
      setVadRatio(0);
      setVadActive(false);
      return;
    }
    const timer = setInterval(() => {
      speechPeakRef.current = speechPeakRef.current * 0.78;
      if (speechPeakRef.current < 0.02) speechPeakRef.current = 0;
      setVadRatio(speechPeakRef.current);
    }, 110);
    return () => clearInterval(timer);
  }, [isRecording, isPaused]);

  // 监听录音中真实的切麦/断麦事件，更新通道铭牌
  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    let disposed = false;
    const setup = async () => {
      const u1 = await listen<{ device_label?: string; device_name?: string }>('mic-device-switched', (event) => {
        const label = event.payload?.device_label || event.payload?.device_name;
        if (label) {
          setLiveMicLabel(label);
          setMicOffline(false);
        }
      });
      const u2 = await listen('mic-unavailable', () => {
        setMicOffline(true);
      });
      if (disposed) {
        u1();
        u2();
      } else {
        unlisteners.push(u1, u2);
      }
    };
    void setup();
    return () => {
      disposed = true;
      unlisteners.forEach(u => u());
      if (speechTimerRef.current) clearTimeout(speechTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isRecording) {
      setLiveMicLabel(null);
      setMicOffline(false);
    }
  }, [isRecording]);

  useEffect(() => {
    const checkTauri = async () => {
      try {
        const result = await invoke('is_recording');
        console.log('Tauri is initialized and ready, is_recording result:', result);
      } catch (error) {
        console.error('Tauri initialization error:', error);
        alert('初始化录音失败，请查看控制台了解详情。');
      }
    };
    checkTauri();
  }, []);

  const handleStartRecording = useCallback(async () => {
    if (isStarting || isValidatingModel || isStartingRecording) return;
    console.log('Starting recording...');
    console.log('Selected devices:', selectedDevices);
    console.log('Meeting name:', meetingName);
    console.log('Current isRecording state:', isRecording);

    setShowPlayback(false);
    setTranscript(''); // Clear any previous transcript
    setSpeechDetected(false); // Reset speech detection on new recording

    try {
      // Call the validation callback which will:
      // 1. Check if model is ready
      // 2. Show appropriate toast/modal
      // 3. Call backend if valid
      // 4. Update UI state
      await onRecordingStart();
    } catch (error) {
      console.error('Failed to start recording:', error);
      console.error('Error details:', {
        message: error instanceof Error ? error.message : String(error),
        name: error instanceof Error ? error.name : 'Unknown',
        stack: error instanceof Error ? error.stack : undefined
      });

      // 解析错误信息，给出用户可读的提示
      const errorMsg = error instanceof Error ? error.message : String(error);

      // 设备选择需要更新：后端返回稳定错误码，避免依赖英文文案
      if (isDeviceSelectionNeedsUpdate(errorMsg)) {
        setDeviceError({
          title: t('device.updateSelectionTitle'),
          message: t('recording.deviceSelectionNeedsUpdate'),
        });
      } else if (/microphone|mic|input|麦克风|输入/i.test(errorMsg)) {
        setDeviceError({
          title: t('recording.micNotAvailableTitle'),
          message: t('recording.micNotAvailableBody'),
        });
      } else if (/system audio|speaker|output|系统音频|扬声器|输出/i.test(errorMsg)) {
        setDeviceError({
          title: t('recording.systemAudioNotAvailableTitle'),
          message: t('recording.systemAudioNotAvailableBody'),
        });
      } else if (/permission|权限/i.test(errorMsg)) {
        setDeviceError({
          title: t('recording.permissionRequiredTitle'),
          message: t('recording.permissionRequiredBody'),
        });
      } else {
        setDeviceError({
          title: t('recording.deviceErrorTitle'),
          message: t('recording.failedBody'),
        });
      }
    }
  }, [onRecordingStart, isStarting, isValidatingModel, selectedDevices, meetingName, isRecording]);

  const stopRecordingAction = useCallback(async () => {
    console.log('Executing stop recording...');
    try {
      setIsProcessing(true);
      const dataDir = await appDataDir();
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const savePath = `${dataDir}/recording-${timestamp}.wav`;
      console.log('Saving recording to:', savePath);
      console.log('About to call stop_recording command');
      const result = await invoke<StopOutcome>('stop_recording', {
        args: {
          save_path: savePath
        }
      });
      if (result !== 'stopped') return;
      onStopInitiated?.();
      console.log('stop_recording command completed successfully:', result);
      setRecordingPath(savePath);
      // setShowPlayback(true);
      setIsProcessing(false);
      onRecordingStop(true);
    } catch (error) {
      console.error('Failed to stop recording:', error);
      if (error instanceof Error) {
        console.error('Error details:', {
          message: error.message,
          name: error.name,
          stack: error.stack,
        });
      }
      // 停止接口返回结构化 StopOutcome；"未在录音" 分支已由 `result !== 'stopped'` 处理
      setIsProcessing(false);
      onRecordingStop(false);
    } finally {
      setIsProcessing(false);
      setIsStopping(false);
    }
  }, [onRecordingStop, onStopInitiated]);

  const handleStopRecording = useCallback(async () => {
    console.log('handleStopRecording called - isRecording:', isRecording, 'isStarting:', isStarting, 'isStopping:', isStopping, 'isStartingRecording:', isStartingRecording);
    if (!isRecording || isStarting || isStopping || isGloballyStopping || isStartingRecording) {
      console.log('Early return from handleStopRecording due to state check');
      return;
    }

    console.log('Stopping recording...');

    setIsStopping(true);

    // Immediately trigger the stop action
    await stopRecordingAction();
  }, [isRecording, isStarting, isStopping, isGloballyStopping, isStartingRecording, stopRecordingAction, onStopInitiated]);

  const handlePauseRecording = useCallback(async () => {
    if (!isRecording || isPaused || isPausing) return;

    console.log('Pausing recording...');
    setIsPausing(true);

    try {
      await invoke('pause_recording');
      // isPaused state now managed by RecordingStateContext via events
      console.log('Recording paused successfully');
    } catch (error) {
      console.error('Failed to pause recording:', error);
      alert('暂停录音失败，请查看控制台了解详情。');
    } finally {
      setIsPausing(false);
    }
  }, [isRecording, isPaused, isPausing]);

  const handleResumeRecording = useCallback(async () => {
    if (!isRecording || !isPaused || isResuming) return;

    console.log('Resuming recording...');
    setIsResuming(true);

    try {
      await invoke('resume_recording');
      // isPaused state now managed by RecordingStateContext via events
      console.log('Recording resumed successfully');
    } catch (error) {
      console.error('Failed to resume recording:', error);
      alert('恢复录音失败，请查看控制台了解详情。');
    } finally {
      setIsResuming(false);
    }
  }, [isRecording, isPaused, isResuming]);

  useEffect(() => {
    return () => {
      // Cleanup on unmount if needed
    };
  }, []);

  useEffect(() => {
    console.log('Setting up recording event listeners');
    let unsubscribes: (() => void)[] = [];

    const setupListeners = async () => {
      try {
        // Transcript error listener - handles both regular and actionable errors
        const transcriptErrorUnsubscribe = await listen('transcript-error', (event) => {
          console.log('transcript-error event received:', event);
          console.error('Transcription error received:', event.payload);
          const errorMessage = event.payload as string;

          setTranscriptionErrors(prev => {
            const newCount = prev + 1;
            console.log('Transcription error count incremented:', newCount);
            return newCount;
          });
          setIsProcessing(false);
          console.log('Calling onRecordingStop(false) due to transcript error');
          onRecordingStop(false);
          if (onTranscriptionError) {
            onTranscriptionError(errorMessage);
          }
        });

        // Transcription error listener - handles structured error objects with actionable flag
        const transcriptionErrorUnsubscribe = await listen<TranscriptionErrorPayload>('transcription-error', (event) => {
          console.log('transcription-error event received:', event);
          console.error('Transcription error received:', event.payload);

          setTranscriptionErrors(prev => {
            const newCount = prev + 1;
            console.log('Transcription error count incremented:', newCount);
            return newCount;
          });
          setIsProcessing(false);

          if (event.payload.phase === 'active') {
            console.log('Calling onRecordingStop(false) due to active transcription error');
            onRecordingStop(false);
          }

          // For actionable errors (like model loading failures), the main page will handle showing the model selector
          // For regular errors, they are handled by useModalState global listener which shows a toast
        });

        // Pause/Resume events are now handled by RecordingStateContext
        // No need for duplicate listeners here

        // Speech detected listener - for UX feedback when VAD detects speech
        const speechDetectedUnsubscribe = await listen('speech-detected', (event) => {
          console.log('speech-detected event received:', event);
          setSpeechDetected(true);
          speechPeakRef.current = 0.62 + Math.random() * 0.38;
          setVadActive(true);
          if (speechTimerRef.current) clearTimeout(speechTimerRef.current);
          speechTimerRef.current = setTimeout(() => setVadActive(false), 700);
        });

        unsubscribes = [
          transcriptErrorUnsubscribe,
          transcriptionErrorUnsubscribe,
          speechDetectedUnsubscribe
        ];
        console.log('Recording event listeners set up successfully');
      } catch (error) {
        console.error('Failed to set up recording event listeners:', error);
      }
    };

    setupListeners();

    return () => {
      console.log('Cleaning up recording event listeners');
      unsubscribes.forEach(unsubscribe => {
        if (unsubscribe && typeof unsubscribe === 'function') {
          unsubscribe();
        }
      });
    };
  }, [onRecordingStop, onTranscriptionError]);

  const { activeDuration, liveTranscription } = recordingState;
  const isBusyStopping = (isProcessing || isGloballyStopping) && !isParentProcessing;
  const timecodeSeconds = activeDuration ?? 0;
  const micLabel = liveMicLabel ?? selectedDevices?.micDevice ?? '默认麦克风';
  const sysLabel = selectedDevices?.systemDevice ?? '默认系统音频';
  const startDisabled =
    isStarting || isProcessing || isRecordingDisabled || isValidatingModel || isStartingRecording;

  return (
    <div className="w-full space-y-2">
      <section className="hw-panel relative px-5 pt-3.5 pb-4 sm:px-6 overflow-hidden" aria-label="走带控制台">
        {/* 机架面板四角螺丝 */}
        <span className="hw-screw absolute left-2 top-2" />
        <span className="hw-screw absolute right-2 top-2" />
        <span className="hw-screw absolute left-2 bottom-2" />
        <span className="hw-screw absolute right-2 bottom-2" />

        {/* 面板丝印眉 */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border/80">
          <div className="flex items-center gap-2.5">
            <span className="rounded-[2px] bg-[#16181b] px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-[0.14em] text-lcd-ink">
              MT-05
            </span>
            <span className="hw-label text-foreground/75">走带控制台 · Transport</span>
          </div>
          <div className="flex items-center gap-3 font-mono text-[10px] tracking-wider text-muted-foreground">
            {!hasMicrophonePermission && !isRecording ? (
              <span className="text-amber-600 dark:text-amber-400">未检测到麦克风设备 · 请检查权限</span>
            ) : (
              <span className="hidden sm:inline">LOCAL CAPTURE</span>
            )}
            <span className="hidden sm:inline text-border">|</span>
            <span>TAPE A</span>
          </div>
        </div>

        <div className="mt-3.5 grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-stretch">
          {/* 左：内嵌黑底数码时间码屏 */}
          <div className="lg:col-span-4 hw-lcd px-4 py-3.5 flex flex-col justify-between min-h-[126px] relative select-none">
            <div className="flex items-center justify-between text-[10px] font-medium tracking-[0.18em]">
              <span className="text-lcd-ink/55">TC · TIMECODE</span>
              <span className="flex items-center gap-1.5">
                <span
                  className={`inline-block h-2 w-2 rounded-[1px] ${
                    isRecording
                      ? isPaused
                        ? 'bg-amber-400'
                        : 'bg-primary animate-led-blink shadow-[0_0_6px_#ff5a26]'
                      : 'bg-lcd-ink/30'
                  }`}
                />
                <span className="text-lcd-ink/80">
                  {isRecording ? (isPaused ? 'PAUSE' : 'REC') : isBusyStopping || isParentProcessing ? 'BUSY' : 'STBY'}
                </span>
              </span>
            </div>

            <div
              className={`font-mono text-[38px] xl:text-[42px] font-semibold tabular-nums tracking-[0.04em] leading-none py-2 ${
                isRecording ? 'text-lcd-ink drop-shadow-[0_0_12px_rgba(255,107,44,0.35)]' : 'text-lcd-ink/85'
              }`}
            >
              {formatTimecode(timecodeSeconds)}
            </div>

            <div className="flex items-center justify-between text-[9px] tracking-[0.16em] text-lcd-ink/45">
              <span>{liveTranscription !== false ? 'MODE · LIVE ASR' : 'MODE · AUDIO ONLY'}</span>
              <span>{isPaused ? 'HOLD' : isRecording ? 'RUN' : 'STOP'}</span>
            </div>
          </div>

          {/* 中：真实 VAD 语音活动监测与通道状态 */}
          <div className="lg:col-span-4 rounded-[3px] border border-border bg-muted/40 px-3.5 py-3 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="hw-label">信号监测 · VAD</span>
                <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider text-muted-foreground">
                  <span
                    className={`hw-led ${isRecording && !isPaused && vadActive ? 'bg-emerald-500 shadow-[0_0_6px_rgba(34,197,94,0.75)]' : 'bg-border'}`}
                  />
                  SPEECH
                </span>
              </div>
              <SegmentLeds ratio={vadRatio} active={isRecording && !isPaused} count={26} />
              <div className="mt-1.5 flex justify-between font-mono text-[9px] text-muted-foreground/60 tracking-wider">
                <span>IDLE</span>
                <span>{isPaused ? '暂停保持' : isRecording ? (vadActive ? '语音活动中' : '监听环境音') : '信号待机'}</span>
                <span>VOICE</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-[2px] border border-border bg-card px-2 py-1.5 min-w-0">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[9px] tracking-wider text-muted-foreground">CH-1 MIC</span>
                  <span
                    className={`hw-led !w-1.5 !h-1.5 ${
                      micOffline
                        ? 'bg-destructive'
                        : isRecording && !isPaused
                          ? 'bg-emerald-500'
                          : isRecording && isPaused
                            ? 'bg-amber-500'
                            : 'bg-border'
                    }`}
                  />
                </div>
                <div className="mt-1 truncate text-[11px] font-medium text-foreground" title={micLabel}>
                  {micLabel}
                </div>
              </div>
              <div className="rounded-[2px] border border-border bg-card px-2 py-1.5 min-w-0">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[9px] tracking-wider text-muted-foreground">CH-2 SYS</span>
                  <span
                    className={`hw-led !w-1.5 !h-1.5 ${
                      isRecording && !isPaused ? 'bg-emerald-500' : isRecording && isPaused ? 'bg-amber-500' : 'bg-border'
                    }`}
                  />
                </div>
                <div className="mt-1 truncate text-[11px] font-medium text-foreground" title={sysLabel}>
                  {sysLabel}
                </div>
              </div>
            </div>
          </div>

          {/* 右：机械走带按键组（注意保持 button 顺序：待机 [0]=开始；录音 [0]=暂停/继续, [1]=停止） */}
          <div className="lg:col-span-4 rounded-[3px] border border-border bg-muted/40 px-3.5 py-3 flex flex-col justify-center">
            {isBusyStopping || isParentProcessing ? (
              <div className="flex items-center justify-center gap-3 py-5">
                <div className="h-4 w-4 animate-spin rounded-[1px] border-2 border-primary border-t-transparent" />
                <span className="text-xs font-medium text-muted-foreground">
                  {isBusyStopping ? '正在处理录音…' : '正在完成转录…'}
                </span>
              </div>
            ) : !isRecording ? (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => {
                    void handleStartRecording();
                  }}
                  disabled={startDisabled}
                  title="开始录音"
                  className={`w-full h-16 rounded-[4px] flex items-center justify-center gap-3 font-display text-base font-bold tracking-wide transition-all ${
                    startDisabled
                      ? 'bg-muted text-muted-foreground border border-border cursor-not-allowed'
                      : 'bg-primary text-primary-foreground border border-primary shadow-[0_4px_0_var(--key-primary-edge)] hover:bg-primary/95 active:translate-y-[4px] active:shadow-none'
                  }`}
                >
                  {isValidatingModel || isStartingRecording ? (
                    <span className="h-5 w-5 animate-spin rounded-[2px] border-2 border-current border-t-transparent" />
                  ) : (
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#16181b]">
                      <span className="h-2 w-2 rounded-full bg-primary" />
                    </span>
                  )}
                  <span>{isStartingRecording ? '正在启动…' : '开始录音'}</span>
                  <span className="font-mono text-[11px] font-semibold tracking-widest opacity-70">REC</span>
                </button>
                <div className="flex items-center justify-between px-0.5 font-mono text-[9px] tracking-[0.14em] text-muted-foreground">
                  <span>PRESS TO CAPTURE</span>
                  <span>{hasMicrophonePermission ? 'MIC READY' : 'NO MIC'}</span>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (isPaused) {
                        void handleResumeRecording();
                      } else {
                        void handlePauseRecording();
                      }
                    }}
                    disabled={isPausing || isResuming || isStopping}
                    title={isPaused ? '继续录音' : '暂停录音'}
                    className="hw-key h-16 flex flex-col items-center justify-center gap-1 font-semibold text-xs"
                  >
                    {isPaused ? <Play className="w-4 h-4 fill-current" /> : <Pause className="w-4 h-4 fill-current" />}
                    <span>
                      {isPausing ? '暂停中…' : isResuming ? '继续中…' : isPaused ? '继续' : '暂停'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      void handleStopRecording();
                    }}
                    disabled={isStopping || isPausing || isResuming || isStartingRecording}
                    title="停止录音"
                    className="h-16 rounded-[3px] border border-[#111214] bg-[#1d1f23] text-white shadow-[0_3px_0_#08090a] hover:bg-[#292c32] active:translate-y-[3px] active:shadow-none transition-all flex flex-col items-center justify-center gap-1 font-semibold text-xs disabled:opacity-50"
                  >
                    <Square className="w-3.5 h-3.5 fill-[#ff4d3d] text-[#ff4d3d]" />
                    <span>{isStopping ? '停止中…' : '停止'}</span>
                  </button>
                </div>
                <div className="flex items-center justify-between px-0.5 font-mono text-[9px] tracking-[0.14em] text-muted-foreground">
                  <span>{isPaused ? 'TRANSPORT HOLD' : 'CAPTURING'}</span>
                  <span>STOP = 保存</span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 校验状态提示 */}
        {isValidatingModel && (
          <div className="mt-2.5 text-xs text-muted-foreground font-mono">正在校验语音识别…</div>
        )}
      </section>

      {/* 设备错误警示 */}
      {deviceError && (
        <Alert variant="destructive" className="border-destructive/50 bg-destructive/10">
          <AlertCircle className="h-4 w-4" />
          <button
            type="button"
            onClick={() => setDeviceError(null)}
            className="absolute right-3 top-3 text-destructive/80 hover:text-destructive transition-colors"
            aria-label="关闭提示"
          >
            <X className="h-4 w-4" />
          </button>
          <AlertTitle className="text-destructive font-semibold mb-1.5">
            {deviceError.title}
          </AlertTitle>
          <AlertDescription className="text-foreground/90 text-xs">
            {deviceError.message.split('\n').map((line, i) => (
              <div key={i} className={i > 0 ? 'ml-2' : ''}>
                {line}
              </div>
            ))}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
};