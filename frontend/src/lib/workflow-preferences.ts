import { Store } from '@tauri-apps/plugin-store';

const STORE_FILE = 'preferences.json';

export const AUTO_TRANSCRIBE_AFTER_RECORDING_KEY = 'auto_transcribe_after_recording';
export const AUTO_GENERATE_SUMMARY_KEY = 'auto_generate_summary_after_transcription';
export const DEFAULT_SUMMARY_TEMPLATE_KEY = 'default_summary_template_id';

export const DEFAULT_SUMMARY_TEMPLATE_ID = 'standard_meeting';
export const WORKFLOW_PREFS_UPDATED_EVENT = 'meetily:workflow-preferences-updated';

export interface WorkflowPreferences {
  /** 录音结束后（纯录音模式）是否自动使用当前引擎转录 */
  autoTranscribeAfterRecording: boolean;
  /** 转录完成（若启用校准则在校准完成）后是否自动生成会议摘要 */
  autoGenerateSummaryAfterTranscription: boolean;
  /** 自动生成摘要及新打开会议页时默认使用的摘要模板 ID */
  defaultSummaryTemplateId: string;
}

export const DEFAULT_WORKFLOW_PREFERENCES: WorkflowPreferences = {
  autoTranscribeAfterRecording: true,
  autoGenerateSummaryAfterTranscription: false,
  defaultSummaryTemplateId: DEFAULT_SUMMARY_TEMPLATE_ID,
};

export async function loadWorkflowPreferences(): Promise<WorkflowPreferences> {
  try {
    const store = await Store.load(STORE_FILE);
    const [autoTranscribe, autoSummary, defaultTemplate] = await Promise.all([
      store.get<boolean>(AUTO_TRANSCRIBE_AFTER_RECORDING_KEY),
      store.get<boolean>(AUTO_GENERATE_SUMMARY_KEY),
      store.get<string>(DEFAULT_SUMMARY_TEMPLATE_KEY),
    ]);
    return {
      autoTranscribeAfterRecording: autoTranscribe !== false,
      autoGenerateSummaryAfterTranscription: autoSummary === true,
      defaultSummaryTemplateId:
        typeof defaultTemplate === 'string' && defaultTemplate.trim()
          ? defaultTemplate.trim()
          : DEFAULT_SUMMARY_TEMPLATE_ID,
    };
  } catch (err) {
    console.warn('Failed to load workflow preferences, using defaults:', err);
    return { ...DEFAULT_WORKFLOW_PREFERENCES };
  }
}

export async function saveWorkflowPreferences(
  patch: Partial<WorkflowPreferences>
): Promise<WorkflowPreferences> {
  const store = await Store.load(STORE_FILE);
  const current = await loadWorkflowPreferences();
  const next: WorkflowPreferences = {
    autoTranscribeAfterRecording:
      patch.autoTranscribeAfterRecording ?? current.autoTranscribeAfterRecording,
    autoGenerateSummaryAfterTranscription:
      patch.autoGenerateSummaryAfterTranscription ?? current.autoGenerateSummaryAfterTranscription,
    defaultSummaryTemplateId:
      patch.defaultSummaryTemplateId !== undefined
        ? (patch.defaultSummaryTemplateId.trim() || DEFAULT_SUMMARY_TEMPLATE_ID)
        : current.defaultSummaryTemplateId,
  };

  if (patch.autoTranscribeAfterRecording !== undefined) {
    await store.set(AUTO_TRANSCRIBE_AFTER_RECORDING_KEY, next.autoTranscribeAfterRecording);
  }
  if (patch.autoGenerateSummaryAfterTranscription !== undefined) {
    await store.set(AUTO_GENERATE_SUMMARY_KEY, next.autoGenerateSummaryAfterTranscription);
  }
  if (patch.defaultSummaryTemplateId !== undefined) {
    await store.set(DEFAULT_SUMMARY_TEMPLATE_KEY, next.defaultSummaryTemplateId);
  }

  await store.save();

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(WORKFLOW_PREFS_UPDATED_EVENT, { detail: next }));
  }

  return next;
}
