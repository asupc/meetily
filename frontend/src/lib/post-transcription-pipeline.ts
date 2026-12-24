import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import type { ProcessTranscriptResponse, Transcript } from '@/types';
import {
  buildEffectiveVocabulary,
  loadTerminologyPreferences,
  type TerminologyPreferences,
} from '@/lib/terminology-preferences';
import {
  composeProofreadMeetingContext,
  composeSummaryContextPrompt,
  hasMeetingTerminology,
  listMeetingSpeakers,
  readMeetingNotes,
  readMeetingTerminology,
  readReferenceFiles,
  readSummaryContext,
  type ReferenceFileText,
  type SummaryContext,
} from '@/lib/meeting-notes';
import {
  detectAndCacheSummaryLanguage,
  readCachedDetectedSummaryLanguage,
  readMeetingSummaryLanguage,
} from '@/lib/summary-language-preferences';
import { loadWorkflowPreferences } from '@/lib/workflow-preferences';
import { readRememberedSummaryModel, readSummarySpeedMode } from '@/lib/summary-preferences';

export interface ProofreadExecutionResult {
  meeting_id: string;
  total_segments: number;
  updated_segments: number;
  skipped_batches: number;
  provider: string;
  model: string;
}

export interface PostTranscriptionPipelineOptions {
  meetingId: string;
  segmentsCount: number;
  /** Optional terminology preferences override (e.g. from RetranscribeDialog) */
  terminologyOverride?: TerminologyPreferences;
  /** Optional explicit flag to override the saved auto-proofread preference */
  autoProofreadOverride?: boolean;
  /** Optional explicit flag to override the saved auto-summary preference */
  autoSummaryOverride?: boolean;
  /** Optional pre-built meeting context string for proofreading */
  meetingContextOverride?: string;
  /** Status callback for UI progress indicators */
  onStageChange?: (stage: 'proofreading' | 'summarizing', message: string) => void;
  /**
   * Optional in-page summary trigger (used when already on `/meeting-details?id=...`
   * so `useSummaryGeneration` owns polling & UI updates directly).
   */
  triggerInPageSummary?: (context: SummaryContext) => Promise<void>;
}

export interface PostTranscriptionPipelineResult {
  proofreadAttempted: boolean;
  proofreadSucceeded: boolean;
  proofreadUpdatedSegments: number;
  proofreadCancelled: boolean;
  proofreadError: string | null;
  summaryAttempted: boolean;
  summaryStarted: boolean;
  summaryError: string | null;
}

async function fetchAllMeetingTranscripts(meetingId: string): Promise<Transcript[]> {
  const firstPage = await invoke<{
    transcripts: Transcript[];
    total_count: number;
    has_more: boolean;
  }>('api_get_meeting_transcripts', {
    meetingId,
    limit: 1,
    offset: 0,
  });

  if (firstPage.total_count === 0) {
    return [];
  }

  const allData = await invoke<{
    transcripts: Transcript[];
    total_count: number;
    has_more: boolean;
  }>('api_get_meeting_transcripts', {
    meetingId,
    limit: firstPage.total_count,
    offset: 0,
  });

  return allData.transcripts;
}

async function resolveLanguageForAutoSummary(
  meetingId: string,
  transcriptTexts: string[]
): Promise<string | null> {
  try {
    const perMeeting = await readMeetingSummaryLanguage(meetingId);
    if (perMeeting.language) return perMeeting.language;
  } catch {
    // fallback
  }

  try {
    const cached = await readCachedDetectedSummaryLanguage(meetingId);
    if (cached) return cached;
  } catch {
    // fallback
  }

  try {
    const detected = await detectAndCacheSummaryLanguage(meetingId, transcriptTexts);
    return detected.language;
  } catch {
    return null;
  }
}

function buildFormattedTranscriptText(
  transcripts: Transcript[],
  speakerNames: Record<string, string>
): { transcriptText: string; transcriptTexts: string[] } {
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
    transcriptText: transcripts
      .map(
        (item) =>
          `${formatTime(item.audio_start_time, item.timestamp)} ${speakerLabel(item.speaker)}${item.text}`
      )
      .join('\n'),
    transcriptTexts: transcripts.map((item) => item.text),
  };
}

/**
 * Trigger background summary generation directly via Tauri commands (used after
 * recording stop before navigating to `/meeting-details`, which will then
 * restore and poll the active summary task automatically).
 */
export async function triggerBackgroundSummaryGeneration(
  meetingId: string,
  summaryContext: SummaryContext,
  templateId: string
): Promise<ProcessTranscriptResponse> {
  const rawConfig = await invoke<{
    provider?: string | null;
    model?: string | null;
    ollamaEndpoint?: string | null;
  } | null>('api_get_model_config');

  if (!rawConfig || !rawConfig.provider) {
    throw new Error('尚未配置 AI 摘要模型，请前往「设置 → 摘要」配置。');
  }

  let provider = rawConfig.provider;
  let modelName = rawConfig.model || '';

  if (provider === 'custom-openai' || provider === 'custom-anthropic') {
    const customConfig = await invoke<{
      protocol?: string | null;
      model?: string | null;
    } | null>('api_get_custom_openai_config');
    if (customConfig?.protocol === 'anthropic') {
      provider = 'custom-anthropic';
    } else if (customConfig?.protocol === 'openai') {
      provider = 'custom-openai';
    }
    if (customConfig?.model) {
      modelName = customConfig.model;
    }
    const rememberedModel = readRememberedSummaryModel(meetingId);
    if (rememberedModel) {
      modelName = rememberedModel;
    }
  } else if (provider === 'ollama') {
    const models = await invoke<unknown[]>('get_ollama_models', {
      endpoint: rawConfig.ollamaEndpoint || null,
    });
    if (models.length === 0) {
      throw new Error('未找到可用的 Ollama 模型，请先在「设置 → 摘要」中下载模型。');
    }
  } else if (provider === 'builtin-ai') {
    if (!modelName) {
      throw new Error('尚未选择内置 AI 摘要模型，请在「设置 → 摘要」中选择模型。');
    }
    const isReady = await invoke<boolean>('builtin_ai_is_model_ready', {
      modelName,
      refresh: true,
    });
    if (!isReady) {
      throw new Error('内置 AI 摘要模型尚未就绪，请检查「设置 → 摘要」。');
    }
  }

  if (!modelName.trim()) {
    throw new Error('摘要模型名称为空，请前往「设置 → 摘要」完成配置。');
  }

  const allTranscripts = await fetchAllMeetingTranscripts(meetingId);
  if (allTranscripts.length === 0) {
    throw new Error('没有可用于生成摘要的转录文本。');
  }

  const [notes, roster] = await Promise.all([
    readMeetingNotes(meetingId).catch(() => ({ speaker_names: {} as Record<string, string> })),
    listMeetingSpeakers(meetingId).catch(() => []),
  ]);

  let referenceTexts: ReferenceFileText[] = [];
  if (summaryContext.referenceFiles.length > 0) {
    try {
      referenceTexts = await readReferenceFiles(
        summaryContext.referenceFiles.map((file) => file.path)
      );
    } catch (err) {
      console.warn('Failed to read reference files for auto summary:', err);
    }
  }

  const referenceContext = referenceTexts
    .filter((file) => !file.error && file.text.trim())
    .map((file) => `### ${file.name}\n${file.text.trim()}`)
    .join('\n\n');

  const customPrompt = composeSummaryContextPrompt(summaryContext, roster, referenceTexts);
  const { transcriptText, transcriptTexts } = buildFormattedTranscriptText(
    allTranscripts,
    notes.speaker_names ?? {}
  );
  const summaryLanguage = await resolveLanguageForAutoSummary(meetingId, transcriptTexts);

  return invoke<ProcessTranscriptResponse>('api_process_transcript', {
    text: transcriptText,
    model: provider,
    modelName,
    meetingId,
    chunkSize: 40000,
    overlap: 1000,
    customPrompt,
    referenceContext,
    templateId,
    summaryLanguage,
    speedMode: readSummarySpeedMode(),
  });
}

/**
 * Shared post-transcription automation pipeline:
 * 1) Optional automatic LLM terminology proofreading (when enabled and vocabulary/context exists)
 * 2) Optional automatic AI summary generation (runs AFTER proofreading so summary uses calibrated text)
 */
export async function runPostTranscriptionPipeline(
  options: PostTranscriptionPipelineOptions
): Promise<PostTranscriptionPipelineResult> {
  const result: PostTranscriptionPipelineResult = {
    proofreadAttempted: false,
    proofreadSucceeded: false,
    proofreadUpdatedSegments: 0,
    proofreadCancelled: false,
    proofreadError: null,
    summaryAttempted: false,
    summaryStarted: false,
    summaryError: null,
  };

  if (options.segmentsCount <= 0) {
    return result;
  }

  const [globalTermPrefs, workflowPrefs, meetingTerm, summaryContext] = await Promise.all([
    loadTerminologyPreferences(),
    loadWorkflowPreferences(),
    readMeetingTerminology(options.meetingId).catch(() => null),
    readSummaryContext(options.meetingId).catch(() => ({
      topics: '',
      participants: '',
      background: '',
      references: '',
      referenceFiles: [],
    })),
  ]);

  const effectiveTermPrefs: TerminologyPreferences =
    options.terminologyOverride ??
    (meetingTerm && hasMeetingTerminology(meetingTerm)
      ? {
          ...globalTermPrefs,
          selectedIndustries: meetingTerm.selectedIndustries,
          customTerms: meetingTerm.customTerms,
        }
      : globalTermPrefs);

  const shouldProofread =
    options.autoProofreadOverride ?? effectiveTermPrefs.autoProofreadAfterTranscription;
  const shouldAutoSummary =
    options.autoSummaryOverride ?? workflowPrefs.autoGenerateSummaryAfterTranscription;

  // Stage 1: Automatic terminology proofreading
  if (shouldProofread) {
    const { industryNames, vocabulary } = buildEffectiveVocabulary(effectiveTermPrefs);
    const meetingContext = (
      options.meetingContextOverride ?? composeProofreadMeetingContext(summaryContext)
    ).trim();

    if (vocabulary.length > 0 || meetingContext.length > 0) {
      result.proofreadAttempted = true;
      options.onStageChange?.('proofreading', '正在自动进行行业术语校准…');
      try {
        const proofreadRes = await invoke<ProofreadExecutionResult>(
          'proofread_meeting_transcripts',
          {
            meetingId: options.meetingId,
            industryNames,
            vocabulary,
            meetingContext: meetingContext || null,
          }
        );
        result.proofreadSucceeded = true;
        result.proofreadUpdatedSegments = proofreadRes.updated_segments;
      } catch (err: unknown) {
        const msg =
          typeof err === 'string'
            ? err
            : err instanceof Error
              ? err.message
              : String(err);
        if (msg.includes('取消')) {
          result.proofreadCancelled = true;
        } else {
          result.proofreadError = msg;
        }
      }
    }
  }

  // Stage 2: Automatic summary generation (runs after proofreading finishes)
  if (shouldAutoSummary) {
    result.summaryAttempted = true;
    options.onStageChange?.('summarizing', '正在自动启动会议摘要生成…');
    try {
      if (options.triggerInPageSummary) {
        await options.triggerInPageSummary(summaryContext);
      } else {
        await triggerBackgroundSummaryGeneration(
          options.meetingId,
          summaryContext,
          workflowPrefs.defaultSummaryTemplateId
        );
      }
      result.summaryStarted = true;
    } catch (err: unknown) {
      const msg =
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : String(err);
      result.summaryError = msg;
      toast.warning('自动生成摘要未启动', {
        description: `${msg}，可在会议详情页手动生成。`,
      });
    }
  }

  return result;
}
