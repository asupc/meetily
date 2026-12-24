export type SummarySpeedMode = 'fast' | 'standard' | 'detailed';

export interface SummarySpeedOption {
  value: SummarySpeedMode;
  label: string;
  shortLabel: string;
  hint: string;
}

export const DEFAULT_SUMMARY_SPEED_MODE: SummarySpeedMode = 'fast';

export const SUMMARY_SPEED_OPTIONS: SummarySpeedOption[] = [
  {
    value: 'fast',
    label: '极速（推荐）',
    shortLabel: '极速',
    hint: '跳过全量预梳理，直接按模板一次成稿（超长会议才并发精简提取），速度最快。',
  },
  {
    value: 'standard',
    label: '标准（要点提炼）',
    shortLabel: '标准',
    hint: '先按约 30% 篇幅并发提炼硬事实（最多合并 1 次），再生成纪要，兼顾细节与速度。',
  },
  {
    value: 'detailed',
    label: '精细（全量梳理）',
    shortLabel: '精细',
    hint: '完整两阶段全量事实梳理与多轮归并，细节最多，但耗时明显更长。',
  },
];

export function normaliseSummarySpeedMode(raw: unknown): SummarySpeedMode {
  return raw === 'standard' || raw === 'detailed' || raw === 'fast'
    ? raw
    : DEFAULT_SUMMARY_SPEED_MODE;
}

const SPEED_MODE_STORAGE_KEY = 'meetily.summarySpeedMode.v1';
const meetingModelKey = (meetingId: string) => `meetily.summaryModel.${meetingId}`;

function safeGetItem(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export function readSummarySpeedMode(): SummarySpeedMode {
  return normaliseSummarySpeedMode(safeGetItem(SPEED_MODE_STORAGE_KEY));
}

export function writeSummarySpeedMode(mode: SummarySpeedMode): void {
  safeSetItem(SPEED_MODE_STORAGE_KEY, normaliseSummarySpeedMode(mode));
}

export function readRememberedSummaryModel(meetingId: string): string | null {
  const v = safeGetItem(meetingModelKey(meetingId))?.trim();
  return v || null;
}

export function writeRememberedSummaryModel(meetingId: string, model: string): void {
  const trimmed = model.trim();
  if (!trimmed) return;
  safeSetItem(meetingModelKey(meetingId), trimmed);
}

export function resolveEffectiveSummaryModel(
  override: string | null | undefined,
  remembered: string | null | undefined,
  defaultModel: string | null | undefined
): string {
  return override?.trim() || remembered?.trim() || defaultModel?.trim() || '';
}

export function mergeModelOptions(models: Array<string | null | undefined>, preferred?: string | null): string[] {
  const result: string[] = [];
  const push = (raw?: string | null) => {
    const t = raw?.trim();
    if (t && !result.includes(t)) result.push(t);
  };
  push(preferred);
  for (const m of models) push(m);
  return result;
}
