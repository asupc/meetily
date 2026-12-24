import { useState, useCallback, useRef, useEffect } from 'react';
import {
  CancelSummaryResponse,
  MeetingSummary,
  ProcessTranscriptResponse,
  SummaryProcessResponse,
  Transcript,
} from '@/types';
import { ModelConfig } from '@/components/ModelSettingsModal';
import {
  formatSummaryProviderLabel,
  isCustomSummaryProvider,
} from '@/services/configService';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { invoke as invokeTauri } from '@tauri-apps/api/core';
import { toast } from 'sonner';

import {
  detectAndCacheSummaryLanguage,
  readMeetingSummaryLanguage,
  readCachedDetectedSummaryLanguage,
} from '@/lib/summary-language-preferences';
import { parseSummaryContent, readSummaryMetadata } from '@/lib/summary-content';
import { readMeetingNotes } from '@/lib/meeting-notes';
import {
  SummarySpeedMode,
  readRememberedSummaryModel,
  readSummarySpeedMode,
  resolveEffectiveSummaryModel,
  writeRememberedSummaryModel,
} from '@/lib/summary-preferences';
import type { SummaryTiming } from '@/lib/meeting-timing';

async function resolveSummaryLanguage(
  meetingId: string,
  transcriptTexts: string[]
): Promise<string | null> {
  try {
    const perMeeting = await readMeetingSummaryLanguage(meetingId);
    if (perMeeting.language) return perMeeting.language;
  } catch (err) {
    console.warn('Failed to load meeting summary language:', err);
    toast.warning('无法加载已保存的摘要语言', {
      description: '本次生成使用“自动”。',
    });
  }

  try {
    const cachedDetected = await readCachedDetectedSummaryLanguage(meetingId);
    if (cachedDetected) return cachedDetected;
  } catch (err) {
    console.warn('Failed to load cached detected summary language:', err);
  }

  try {
    const detection = await detectAndCacheSummaryLanguage(meetingId, transcriptTexts);
    if (detection.reason === 'tie') {
      toast.warning('检测到双语转录', {
        description: '如果“自动”选择了错误的回退语言，请手动指定摘要语言。',
      });
    }
    return detection.language;
  } catch (err) {
    console.warn('Failed to detect transcript summary language:', err);
    return null;
  }
}

type SummaryStatus = 'idle' | 'processing' | 'summarizing' | 'regenerating' | 'completed' | 'error';

function restoredSummaryStatus(response?: SummaryProcessResponse | null): SummaryStatus {
  if (!response) return 'idle';
  if (response.status === 'pending' || response.status === 'processing') return 'processing';
  if (response.status === 'error' || response.status === 'failed') return 'error';
  if (parseSummaryContent(response.data)) return 'completed';
  if (response.status === 'completed') return 'error';
  return 'idle';
}

interface UseSummaryGenerationProps {
  initialSummary?: SummaryProcessResponse | null;
  meeting: {
    id: string;
  };
  transcripts: Transcript[];
  modelConfig: ModelConfig;
  isModelConfigLoading: boolean;
  selectedTemplate: string;
  onMeetingUpdated?: () => Promise<void>;
  updateMeetingTitle: (title: string) => void;
  setAiSummary: (summary: MeetingSummary | null) => void;
  onOpenModelSettings?: () => void;
  /** Re-reads reference files by path; used on regeneration so edits are picked up. */
  readReferences?: (paths: string[]) => Promise<string>;
  /** Selected model for this meeting's summary generation (one-off override, not global default). */
  selectedSummaryModel?: string | null;
}

export function useSummaryGeneration({
  initialSummary,
  meeting,
  transcripts,
  modelConfig,
  isModelConfigLoading,
  selectedTemplate,
  onMeetingUpdated,
  updateMeetingTitle,
  setAiSummary,
  onOpenModelSettings,
  readReferences,
  selectedSummaryModel,
}: UseSummaryGenerationProps) {
  const restored = initialSummary?.meeting_id === meeting.id ? initialSummary : null;
  const [summaryStatus, setSummaryStatus] = useState<SummaryStatus>(() => restoredSummaryStatus(restored));
  const [summaryTiming, setSummaryTiming] = useState<SummaryTiming | null>(() =>
    restored
      ? {
          end: restored.end,
          start: restored.start,
          processingTime: restored.processing_time ?? null,
        }
      : null,
  );
  const [summaryError, setSummaryError] = useState<string | null>(() =>
    restoredSummaryStatus(restored) === 'error'
      ? restored?.error || '摘要生成失败，请重试。'
      : null,
  );
  const [summaryProgressLabel, setSummaryProgressLabel] = useState<string | null>(null);
  const [summaryStartedAt, setSummaryStartedAt] = useState<number | null>(() => {
    if (restoredSummaryStatus(restored) !== 'processing') return null;
    const parsed = restored?.start ? new Date(restored.start).getTime() : NaN;
    return Number.isFinite(parsed) ? parsed : Date.now();
  });
  const summaryStatusRef = useRef<SummaryStatus>(summaryStatus);
  summaryStatusRef.current = summaryStatus;
  const mountedRef = useRef(true);
  const visibleMeetingIdRef = useRef(meeting.id);
  visibleMeetingIdRef.current = meeting.id;
  const generationIdRef = useRef(0);
  const activeProcessIdRef = useRef<string | null>(null);
  // Last user-provided context, so regeneration keeps it.
  const regenerationContextRef = useRef('');
  const regenerationReferencePathsRef = useRef<string[]>([]);
  const { startSummaryPolling, stopSummaryPolling } = useSidebar();

  const getSummaryStatusMessage = useCallback((status: SummaryStatus) => {
    switch (status) {
      case 'processing':
        return '正在处理转录…';
      case 'summarizing':
        return '正在生成摘要…';
      case 'regenerating':
        return '正在重新生成摘要…';
      case 'completed':
        return '摘要已完成';
      case 'error':
        return '生成摘要时出错';
      default:
        return '';
    }
  }, []);

  const failGeneration = useCallback((
    generationId: number,
    isRegeneration: boolean,
    message: string,
  ) => {
    if (!mountedRef.current || visibleMeetingIdRef.current !== meeting.id || generationId !== generationIdRef.current) {
      return;
    }
    activeProcessIdRef.current = null;
    setSummaryError(message);
    setSummaryStatus('error');
    toast.error(`${isRegeneration ? '重新生成摘要失败' : '生成摘要失败'}`, {
      description: message,
    });
  }, [meeting.id]);

  const handlePollingResult = useCallback(async (
    pollingResult: SummaryProcessResponse,
    generationId: number,
    isRegeneration: boolean,
  ) => {
    if (!mountedRef.current || visibleMeetingIdRef.current !== meeting.id || generationId !== generationIdRef.current) {
      return;
    }
    if (pollingResult.status === 'cancelled') {
      let existing: SummaryProcessResponse;
      try {
        existing = await invokeTauri<SummaryProcessResponse>('api_get_summary', {
          meetingId: meeting.id,
        });
      } catch (error) {
        console.error('Failed to reload summary after cancellation:', error);
        failGeneration(generationId, isRegeneration,
          '摘要生成已取消，但已保存的摘要无法重新加载。请重新打开此会议。');
        return;
      }
      if (!mountedRef.current || visibleMeetingIdRef.current !== meeting.id || generationId !== generationIdRef.current) {
        return;
      }
      const restoredSummary = parseSummaryContent(existing.data);
      setAiSummary(restoredSummary);
      setSummaryStatus(restoredSummary ? 'completed' : 'idle');
      setSummaryError(null);
      activeProcessIdRef.current = null;
      return;
    }

    if (pollingResult.status === 'error' || pollingResult.status === 'failed') {
      const errorMessage = pollingResult.error
        || `${isRegeneration ? '重新生成' : '生成'}摘要失败`;
      if (isRegeneration) {
        let existing: SummaryProcessResponse;
        try {
          existing = await invokeTauri<SummaryProcessResponse>('api_get_summary', {
            meetingId: meeting.id,
          });
        } catch (error) {
          console.error('Failed to reload previous summary after generation failure:', error);
          failGeneration(generationId, isRegeneration,
            `${errorMessage}. The saved summary could not be reloaded. Please reopen this meeting.`);
          return;
        }
        if (!mountedRef.current || visibleMeetingIdRef.current !== meeting.id || generationId !== generationIdRef.current) {
          return;
        }
        const restoredSummary = parseSummaryContent(existing.data);
        if (restoredSummary) {
          setAiSummary(restoredSummary);
          setSummaryStatus('completed');
          setSummaryError(null);
          toast.error('重新生成摘要失败', {
            description: `${errorMessage}。已恢复之前的摘要。`,
          });
          activeProcessIdRef.current = null;
          return;
        }
      }
      failGeneration(generationId, isRegeneration, errorMessage);
      return;
    }

    if (pollingResult.status === 'completed') {
      const summary = parseSummaryContent(pollingResult.data);
      if (!summary) {
        failGeneration(generationId, isRegeneration,
          '摘要生成完成但没有可见内容，请重试。',
        );
        return;
      }
      setSummaryTiming({
        end: pollingResult.end,
        start: pollingResult.start,
        processingTime: pollingResult.processing_time ?? null,
      });
      const metadata = readSummaryMetadata(pollingResult.data);
      const meetingName = metadata.meetingName || pollingResult.meetingName;
      if (meetingName) {
        updateMeetingTitle(meetingName);
      }
      setAiSummary(summary);
      setSummaryStatus('completed');
      activeProcessIdRef.current = null;
      setSummaryError(null);
      if (metadata.normalizationFallback) {
        toast.warning('摘要已使用回退方案生成', {
          description: '摘要规范化失败，已保留原始的清洗后摘要。',
        });
      } else {
        toast.success('摘要生成成功！', {
          description: metadata.reasoningStripped
            ? '会议摘要已生成，模型推理过程已从笔记中过滤。'
            : '会议摘要已生成',
          duration: 4000,
        });
      }
      if (meetingName && onMeetingUpdated) {
        await onMeetingUpdated();
      }
    }
  }, [failGeneration, meeting.id, onMeetingUpdated, setAiSummary, updateMeetingTitle]);

  // Keep polling attached across ordinary rerenders without retaining stale view callbacks.
  const pollingResultRef = useRef(handlePollingResult);
  pollingResultRef.current = handlePollingResult;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (activeProcessIdRef.current) {
        stopSummaryPolling(meeting.id, activeProcessIdRef.current);
      }
    };
  }, [meeting.id, stopSummaryPolling]);

  // Listen for live stage / streamed output size updates emitted by the Rust summary service.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<
          { meetingId: string; stageLabel: string; generatedChars: number; thinkingChars?: number }
        >('summary-progress', (event) => {
          if (!mountedRef.current) return;
          if (event.payload.meetingId !== visibleMeetingIdRef.current) return;
          const st = summaryStatusRef.current;
          if (st !== 'processing' && st !== 'summarizing' && st !== 'regenerating') return;
          const { stageLabel, generatedChars, thinkingChars } = event.payload;
          let suffix = '（正在连接模型…）';
          if (generatedChars > 0) {
            suffix = `（正文已输出约 ${generatedChars.toLocaleString()} 字）`;
          } else if (thinkingChars && thinkingChars > 0) {
            suffix = `（模型思考中，已推理约 ${thinkingChars.toLocaleString()} 字符）`;
          } else {
            suffix = '（模型思考中，请稍候…）';
          }
          setSummaryProgressLabel(`${stageLabel} ${suffix}`);
        })
      )
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // Ignore in non-Tauri environments (e.g. unit tests)
      });
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [meeting.id]);

  useEffect(() => {
    if (!initialSummary || initialSummary.meeting_id !== meeting.id) {
      setSummaryTiming(null);
      return;
    }
    setSummaryTiming({
      end: initialSummary.end,
      start: initialSummary.start,
      processingTime: initialSummary.processing_time ?? null,
    });
    const status = restoredSummaryStatus(initialSummary);
    setSummaryStatus(status);
    if (status === 'processing') {
      const startedAtMs = initialSummary.start ? new Date(initialSummary.start).getTime() : NaN;
      if (Number.isFinite(startedAtMs)) {
        setSummaryStartedAt(startedAtMs);
      } else {
        setSummaryStartedAt((prev) => prev ?? Date.now());
      }
    }
    setSummaryError(status === 'error'
      ? initialSummary.error || '摘要生成失败，请重试。'
      : null);
    if (status !== 'processing' || !initialSummary.start) return;

    const generationId = ++generationIdRef.current;
    activeProcessIdRef.current = initialSummary.start;
    const isRegeneration = !!parseSummaryContent(initialSummary.data);
    startSummaryPolling(meeting.id, initialSummary.start, result =>
      pollingResultRef.current(result, generationId, isRegeneration));
  }, [initialSummary, meeting.id, startSummaryPolling]);

  const processSummary = useCallback(async ({
    transcriptText,
    transcriptTexts,
    customPrompt = '',
    referenceContext = '',
    isRegeneration = false,
    modelOverride,
    speedMode,
  }: {
    transcriptText: string;
    transcriptTexts?: string[];
    customPrompt?: string;
    referenceContext?: string;
    isRegeneration?: boolean;
    modelOverride?: string;
    speedMode?: SummarySpeedMode;
  }) => {
    const generationId = ++generationIdRef.current;
    activeProcessIdRef.current = null;
    setSummaryStatus(isRegeneration ? 'regenerating' : 'processing');
    setSummaryError(null);
    setSummaryProgressLabel('正在准备生成摘要…（模型思考中，请稍候…）');
    setSummaryStartedAt(Date.now());

    try {
      if (!transcriptText.trim()) {
        failGeneration(generationId, isRegeneration, '没有可用的转录文本，请先添加文本。');
        return;
      }

      const effectiveModel = resolveEffectiveSummaryModel(
        modelOverride,
        selectedSummaryModel || readRememberedSummaryModel(meeting.id),
        modelConfig.model
      );
      const effectiveSpeedMode = speedMode ?? readSummarySpeedMode();
      writeRememberedSummaryModel(meeting.id, effectiveModel);

      toast.info(`${isRegeneration ? '正在重新生成摘要…' : '正在生成摘要…'}`, {
        description: `使用 ${formatSummaryProviderLabel(modelConfig.provider)} / ${effectiveModel}`,
        duration: 3000,
      });

      const summaryLanguage = await resolveSummaryLanguage(
        meeting.id,
        transcriptTexts?.length ? transcriptTexts : [transcriptText],
      );
      if (!mountedRef.current || visibleMeetingIdRef.current !== meeting.id || generationId !== generationIdRef.current) {
        return;
      }

      const result = await invokeTauri<ProcessTranscriptResponse>('api_process_transcript', {
        text: transcriptText,
        model: modelConfig.provider,
        modelName: effectiveModel,
        meetingId: meeting.id,
        chunkSize: 40000,
        overlap: 1000,
        customPrompt,
        referenceContext,
        templateId: selectedTemplate,
        summaryLanguage,
        speedMode: effectiveSpeedMode,
      });
      const processId = result.process_id;
      if (!mountedRef.current || visibleMeetingIdRef.current !== meeting.id) return;
      if (generationId !== generationIdRef.current) {
        await invokeTauri('api_cancel_summary', { meetingId: meeting.id, processId }).catch(() => {});
        return;
      }
      activeProcessIdRef.current = processId;

      startSummaryPolling(meeting.id, processId, result =>
        pollingResultRef.current(result, generationId, isRegeneration));
    } catch (error) {
      failGeneration(generationId, isRegeneration, error instanceof Error ? error.message : '摘要生成失败。');
    }
  }, [
    failGeneration,
    meeting.id,
    modelConfig,
    onMeetingUpdated,
    selectedTemplate,
    selectedSummaryModel,
    setAiSummary,
    startSummaryPolling,
    updateMeetingTitle,
  ]);

  // Helper function to fetch ALL transcripts for summary generation
  const fetchAllTranscripts = useCallback(async (meetingId: string): Promise<Transcript[]> => {
    try {
      console.log('📊 Fetching all transcripts for meeting:', meetingId);

      // First, get total count by fetching first page
      const firstPage = await invokeTauri('api_get_meeting_transcripts', {
        meetingId,
        limit: 1,
        offset: 0,
      }) as { transcripts: Transcript[]; total_count: number; has_more: boolean };

      const totalCount = firstPage.total_count;
      console.log(`📊 Total transcripts in database: ${totalCount}`);

      if (totalCount === 0) {
        return [];
      }

      // Fetch all transcripts in one call
      const allData = await invokeTauri('api_get_meeting_transcripts', {
        meetingId,
        limit: totalCount,
        offset: 0,
      }) as { transcripts: Transcript[]; total_count: number; has_more: boolean };

      console.log(`✅ Fetched ${allData.transcripts.length} transcripts from database`);
      return allData.transcripts;
    } catch (error) {
      console.error('❌ Error fetching all transcripts:', error);
      toast.error('获取用于生成摘要的转录失败');
      return [];
    }
  }, []);

  const loadSpeakerNames = useCallback(async () => {
    try {
      const notes = await readMeetingNotes(meeting.id);
      return notes.speaker_names ?? {};
    } catch (error) {
      console.warn('Failed to load speaker names for summary:', error);
      return {} as Record<string, string>;
    }
  }, [meeting.id]);

  const buildSummaryTranscriptPayload = useCallback((
    allTranscripts: Transcript[],
    speakerNames: Record<string, string> = {}
  ) => {
    const formatTime = (seconds: number | undefined, fallbackTimestamp: string): string => {
      if (seconds === undefined) {
        return fallbackTimestamp;
      }
      const totalSecs = Math.floor(seconds);
      return `[${Math.floor(totalSecs / 60).toString().padStart(2, '0')}:${(totalSecs % 60).toString().padStart(2, '0')}]`;
    };
    const speakerLabel = (speaker: string | null | undefined): string => {
      if (!speaker) return '';
      return `${speakerNames[speaker] ?? `说话人 ${speaker}`}: `;
    };

    return {
      transcriptText: allTranscripts
        .map((transcript) =>
          `${formatTime(transcript.audio_start_time, transcript.timestamp)} ${speakerLabel(transcript.speaker)}${transcript.text}`
        )
        .join('\n'),
      transcriptTexts: allTranscripts.map((transcript) => transcript.text),
    };
  }, []);

  const showPreflightError = useCallback((message: string) => {
    setSummaryError(message);
    setSummaryStatus('error');
    toast.error(message);
  }, []);

  const handleGenerateSummary = useCallback(async (
    contextPrompt: string = '',
    referenceContext: string = '',
    referencePaths: string[] = [],
    modelOverride?: string,
    speedMode?: SummarySpeedMode
  ) => {
    if (isModelConfigLoading) {
      toast.info('正在加载模型配置，请稍候…');
      return;
    }
    const effectiveModelForCheck = resolveEffectiveSummaryModel(
      modelOverride,
      selectedSummaryModel,
      modelConfig.model
    );
    const allTranscripts = await fetchAllTranscripts(meeting.id);
    if (!allTranscripts.length) {
      showPreflightError('没有可用于生成摘要的转录内容');
      return;
    }

    try {
      if (isCustomSummaryProvider(modelConfig.provider)) {
        if (!effectiveModelForCheck.trim()) {
          showPreflightError('尚未配置自定义摘要服务的端点与模型，请先完成模型配置。');
          onOpenModelSettings?.();
          return;
        }
      }
      if (modelConfig.provider === 'ollama') {
        const models = await invokeTauri<unknown[]>('get_ollama_models', {
          endpoint: modelConfig.ollamaEndpoint || null,
        });
        if (models.length === 0) {
          showPreflightError('未找到 Ollama 模型，请在模型设置中下载 gemma3:1b。');
          return;
        }
      }
      if (modelConfig.provider === 'builtin-ai') {
        if (!modelConfig.model) {
          showPreflightError('尚未选择内置 AI 模型，请在设置中选择一个模型。');
          onOpenModelSettings?.();
          return;
        }
        const isReady = await invokeTauri<boolean>('builtin_ai_is_model_ready', {
          modelName: modelConfig.model,
          refresh: true,
        });
        if (!isReady) {
          showPreflightError('内置 AI 模型尚未就绪，请检查模型设置。');
          onOpenModelSettings?.();
          return;
        }
      }
    } catch (error) {
      console.error('Failed to validate summary model:', error);
      showPreflightError('校验摘要模型失败，请检查模型设置。');
      return;
    }

    const speakerNames = await loadSpeakerNames();

    regenerationContextRef.current = contextPrompt;
    regenerationReferencePathsRef.current = referencePaths;
    await processSummary({
      ...buildSummaryTranscriptPayload(allTranscripts, speakerNames),
      customPrompt: contextPrompt,
      referenceContext,
      modelOverride: effectiveModelForCheck,
      speedMode,
    });
  }, [
    buildSummaryTranscriptPayload,
    fetchAllTranscripts,
    isModelConfigLoading,
    meeting.id,
    modelConfig,
    onOpenModelSettings,
    processSummary,
    selectedSummaryModel,
    showPreflightError,
  ]);

  // Public API: Regenerate summary from the current saved transcript
  const handleRegenerateSummary = useCallback(async () => {
    const allTranscripts = await fetchAllTranscripts(meeting.id);

    if (!allTranscripts.length) {
      console.error('No transcripts available for regeneration');
      toast.error('没有可用于重新生成摘要的转录');
      return;
    }

    const speakerNames = await loadSpeakerNames();

    // Re-read reference files so edits since the last generation are picked up.
    let referenceContext = '';
    const paths = regenerationReferencePathsRef.current;
    if (readReferences && paths.length > 0) {
      try {
        referenceContext = await readReferences(paths);
      } catch (error) {
        console.warn('Failed to re-read reference files for regeneration:', error);
      }
    }

    await processSummary({
      ...buildSummaryTranscriptPayload(allTranscripts, speakerNames),
      customPrompt: regenerationContextRef.current,
      referenceContext,
      isRegeneration: true
    });
  }, [meeting.id, fetchAllTranscripts, buildSummaryTranscriptPayload, processSummary, readReferences]);

  // Public API: Stop ongoing summary generation
  const handleStopGeneration = useCallback(async () => {
    const generationId = generationIdRef.current;
    const processId = activeProcessIdRef.current;
    if (!processId) {
      generationIdRef.current += 1;
      activeProcessIdRef.current = null;
      setSummaryStatus('idle');
      setSummaryError(null);
      toast.info('摘要生成已停止', {
        description: '你可以随时生成新的摘要',
        duration: 3000,
      });
      return;
    }

    try {
      const result = await invokeTauri<CancelSummaryResponse>('api_cancel_summary', {
        meetingId: meeting.id,
        processId,
      });
      if (!mountedRef.current || visibleMeetingIdRef.current !== meeting.id || generationId !== generationIdRef.current) {
        return;
      }
      if (result.cancelled) {
        generationIdRef.current += 1;
        activeProcessIdRef.current = null;
        stopSummaryPolling(meeting.id, processId);
        setSummaryStatus('idle');
        setSummaryError(null);
        toast.info('摘要生成已停止', {
          description: '你随时可以重新生成摘要',
          duration: 3000,
        });
      } else if (activeProcessIdRef.current === processId) {
        toast.info('摘要正在完成中', {
          description: '正在等待最新结果。',
        });
      }
    } catch (error) {
      console.error('Failed to cancel summary generation:', error);
      if (
        generationId === generationIdRef.current
        && activeProcessIdRef.current === processId
      ) {
        toast.error('停止摘要生成失败', {
          description: '生成仍在进行中，正在等待最新状态。',
        });
      }
    }
  }, [meeting.id, stopSummaryPolling]);

  return {
    summaryStatus,
    summaryError,
    summaryTiming,
    summaryProgressLabel,
    summaryStartedAt,
    handleGenerateSummary,
    handleRegenerateSummary,
    handleStopGeneration,
    getSummaryStatusMessage,
  };
}
