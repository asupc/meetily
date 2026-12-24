export const DEFAULT_QWEN_ASR_ENDPOINT = 'http://127.0.0.1:8765';
export const DEFAULT_QWEN_ASR_MODEL = 'Qwen/Qwen3-ASR-1.7B';
export const DEFAULT_QWEN_ASR_SOURCE: QwenAsrDownloadSource = 'modelscope';

export type QwenAsrDownloadSource = 'modelscope' | 'huggingface';
export type RetranscribeEngineChoice = 'whisper' | 'parakeet' | 'qwen_asr';

export const QWEN_ASR_MODEL_OPTIONS = [
  {
    id: 'Qwen/Qwen3-ASR-1.7B',
    label: 'Qwen3-ASR-1.7B（推荐 · 高精度上下文感知）',
    sizeHint: '约 3.4GB · 显存占用约 4GB（适配 RTX 5060）',
  },
  {
    id: 'Qwen/Qwen3-ASR-0.6B',
    label: 'Qwen3-ASR-0.6B（轻量 · 更快更省显存）',
    sizeHint: '约 1.2GB · 显存占用约 2GB',
  },
] as const;

const STORAGE_KEY = 'meetily.qwenAsrPreferences.v1';

export interface QwenAsrPreferences {
  endpoint: string;
  preferredEngine?: RetranscribeEngineChoice;
  modelId: string;
  downloadSource: QwenAsrDownloadSource;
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

export interface QwenAsrManagerStatus {
  python_available: boolean;
  python_version: string | null;
  venv_ready: boolean;
  model_id: string;
  model_downloaded: boolean;
  model_size_mb: number;
  managed_running: boolean;
  endpoint: string;
  install_dir: string;
  busy_action: string | null;
  status_message: string;
  last_error: string | null;
  recent_logs: string[];
  health: QwenAsrHealth | null;
}

export function loadQwenAsrPreferences(): QwenAsrPreferences {
  if (typeof window === 'undefined') {
    return {
      endpoint: DEFAULT_QWEN_ASR_ENDPOINT,
      modelId: DEFAULT_QWEN_ASR_MODEL,
      downloadSource: DEFAULT_QWEN_ASR_SOURCE,
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        endpoint: DEFAULT_QWEN_ASR_ENDPOINT,
        modelId: DEFAULT_QWEN_ASR_MODEL,
        downloadSource: DEFAULT_QWEN_ASR_SOURCE,
      };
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
      modelId:
        typeof parsed.modelId === 'string' && parsed.modelId.trim()
          ? parsed.modelId.trim()
          : DEFAULT_QWEN_ASR_MODEL,
      downloadSource:
        parsed.downloadSource === 'huggingface' ? 'huggingface' : 'modelscope',
    };
  } catch {
    return {
      endpoint: DEFAULT_QWEN_ASR_ENDPOINT,
      modelId: DEFAULT_QWEN_ASR_MODEL,
      downloadSource: DEFAULT_QWEN_ASR_SOURCE,
    };
  }
}

export function saveQwenAsrPreferences(prefs: Partial<QwenAsrPreferences>): void {
  if (typeof window === 'undefined') return;
  try {
    const current = loadQwenAsrPreferences();
    const merged: QwenAsrPreferences = {
      endpoint: (prefs.endpoint ?? current.endpoint).trim() || DEFAULT_QWEN_ASR_ENDPOINT,
      preferredEngine:
        prefs.preferredEngine !== undefined ? prefs.preferredEngine : current.preferredEngine,
      modelId: (prefs.modelId ?? current.modelId).trim() || DEFAULT_QWEN_ASR_MODEL,
      downloadSource: prefs.downloadSource ?? current.downloadSource,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    void syncQwenAsrPreferencesToStore(merged);
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Mirror Qwen3-ASR endpoint and model ID into Tauri's `preferences.json` store
 * so Rust live/post-recording transcription paths can resolve them without frontend props.
 */
export async function syncQwenAsrPreferencesToStore(
  prefs?: Partial<QwenAsrPreferences>
): Promise<void> {
  try {
    const effective = { ...loadQwenAsrPreferences(), ...prefs };
    const { Store } = await import('@tauri-apps/plugin-store');
    const store = await Store.load('preferences.json');
    await store.set('qwen_asr_endpoint', effective.endpoint.trim() || DEFAULT_QWEN_ASR_ENDPOINT);
    await store.set('qwen_asr_model', effective.modelId.trim() || DEFAULT_QWEN_ASR_MODEL);
    await store.save();
  } catch {
    // Ignore when running outside Tauri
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
