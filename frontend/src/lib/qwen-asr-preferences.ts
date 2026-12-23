export const DEFAULT_QWEN_ASR_ENDPOINT = 'http://127.0.0.1:8765';

const STORAGE_KEY = 'meetily.qwenAsrPreferences.v1';

export type RetranscribeEngineChoice = 'whisper' | 'parakeet' | 'qwen_asr';

export interface QwenAsrPreferences {
  endpoint: string;
  preferredEngine?: RetranscribeEngineChoice;
}

export interface QwenAsrHealth {
  status: string;
  ready: boolean;
  loading: boolean;
  model: string;
  device: string;
  dtype?: string;
  error?: string | null;
}

export function loadQwenAsrPreferences(): QwenAsrPreferences {
  if (typeof window === 'undefined') {
    return { endpoint: DEFAULT_QWEN_ASR_ENDPOINT };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { endpoint: DEFAULT_QWEN_ASR_ENDPOINT };
    }
    const parsed = JSON.parse(raw) as Partial<QwenAsrPreferences>;
    return {
      endpoint:
        typeof parsed.endpoint === 'string' && parsed.endpoint.trim()
          ? parsed.endpoint.trim()
          : DEFAULT_QWEN_ASR_ENDPOINT,
      preferredEngine:
        parsed.preferredEngine === 'whisper' ||
        parsed.preferredEngine === 'parakeet' ||
        parsed.preferredEngine === 'qwen_asr'
          ? parsed.preferredEngine
          : undefined,
    };
  } catch {
    return { endpoint: DEFAULT_QWEN_ASR_ENDPOINT };
  }
}

export function saveQwenAsrPreferences(prefs: QwenAsrPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        endpoint: prefs.endpoint.trim() || DEFAULT_QWEN_ASR_ENDPOINT,
        preferredEngine: prefs.preferredEngine,
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Build a concise Chinese/English context string for Qwen3-ASR's native
 * contextual biasing, combining meeting topic/background notes and selected
 * industry + custom glossary terms.
 */
export function buildQwenAsrContextPrompt(options: {
  meetingContext?: string;
  industryNames?: string[];
  vocabularyTerms?: string[];
}): string {
  const parts: string[] = [];
  const cleanContext = (options.meetingContext || '').trim();
  if (cleanContext) {
    parts.push(cleanContext);
  }
  const cleanIndustries = (options.industryNames || []).map((s) => s.trim()).filter(Boolean);
  if (cleanIndustries.length > 0) {
    parts.push(`行业领域：${cleanIndustries.join('、')}`);
  }
  const cleanTerms = Array.from(
    new Set((options.vocabularyTerms || []).map((s) => s.trim()).filter(Boolean))
  ).slice(0, 80);
  if (cleanTerms.length > 0) {
    parts.push(`常用术语：${cleanTerms.join('、')}`);
  }
  return parts.join('\n');
}
