import { invoke } from '@tauri-apps/api/core';

/** 一次转录的完成时间（UTC ISO 字符串）与耗时（秒）。 */
export interface TranscriptionTiming {
  completed_at: string;
  duration_seconds?: number | null;
}

/** 概要生成的完成时间、开始时间与生成耗时（秒）。 */
export interface SummaryTiming {
  end: string | null;
  start: string | null;
  processingTime: number | null;
}

export function normaliseTranscriptionTiming(raw: unknown): TranscriptionTiming | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.completed_at !== 'string' || !value.completed_at) return null;
  if (Number.isNaN(new Date(value.completed_at).getTime())) return null;
  const duration =
    typeof value.duration_seconds === 'number' &&
    Number.isFinite(value.duration_seconds) &&
    value.duration_seconds >= 0
      ? value.duration_seconds
      : null;
  return { completed_at: value.completed_at, duration_seconds: duration };
}

export async function readTranscriptionTiming(
  meetingId: string
): Promise<TranscriptionTiming | null> {
  try {
    const notes = await invoke<{ transcription_info?: unknown } | null>(
      'api_get_meeting_notes',
      { meetingId }
    );
    return normaliseTranscriptionTiming(notes?.transcription_info);
  } catch (error) {
    console.warn('Failed to load transcription timing:', error);
    return null;
  }
}

/** 将 ISO 时间格式化为本地时间 `YYYY-MM-DD HH:mm:ss`，无效时返回 null。 */
export function formatLocalDateTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 将秒数格式化为易读耗时，如 `32.5 秒`、`1 分 23 秒`、`1 小时 5 分`。 */
export function formatDurationSeconds(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) {
    return `${Math.round(seconds * 10) / 10} 秒`;
  }
  const totalSeconds = Math.round(seconds);
  const totalMinutes = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (totalMinutes < 60) {
    return secs > 0 ? `${totalMinutes} 分 ${secs} 秒` : `${totalMinutes} 分`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
}

/** 计算概要生成耗时（秒）：优先用后端记录的 processing_time，缺失时用 end - start 兜底。 */
export function resolveSummaryDurationSeconds(timing: SummaryTiming | null | undefined): number | null {
  if (!timing) return null;
  if (timing.processingTime != null && timing.processingTime >= 0) {
    return timing.processingTime;
  }
  if (!timing.end || !timing.start) return null;
  const diff = (new Date(timing.end).getTime() - new Date(timing.start).getTime()) / 1000;
  return Number.isFinite(diff) && diff >= 0 ? diff : null;
}
