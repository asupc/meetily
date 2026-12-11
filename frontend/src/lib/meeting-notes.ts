import { invoke } from '@tauri-apps/api/core';
import type { SpeakerInfo } from '@/types';

/** Structured context the user fills in before generating a summary. */
export interface SummaryContext {
  topics: string;
  participants: string;
  background: string;
  references: string;
  /**
   * Term corrections, one per line, as `wrong => right` (or `wrong=right`).
   * Applied deterministically to the transcript before summarization and also
   * passed to the model so it keeps the corrected spelling.
   */
  glossary: string;
}

export const EMPTY_SUMMARY_CONTEXT: SummaryContext = {
  topics: '',
  participants: '',
  background: '',
  references: '',
  glossary: '',
};

export interface GlossaryEntry {
  wrong: string;
  right: string;
}

/**
 * Parses a glossary block. Accepts `wrong => right`, `wrong = right`, or
 * tab-separated pairs; lines without a separator or with an empty side are
 * ignored.
 */
export function parseGlossary(glossary: string): GlossaryEntry[] {
  return glossary
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^(.*?)\s*(?:=>|=|\t)\s*(.*)$/);
      if (!match) return null;
      const wrong = match[1].trim();
      const right = match[2].trim();
      if (!wrong || !right || wrong === right) return null;
      return { wrong, right };
    })
    .filter((entry): entry is GlossaryEntry => entry !== null)
    // Replace longer terms first so `WaferMapBin` is handled before `WaferMap`.
    .sort((a, b) => b.wrong.length - a.wrong.length);
}

/** Applies the glossary to a transcript using literal, case-sensitive replacement. */
export function applyGlossary(text: string, glossary: string): string {
  const entries = parseGlossary(glossary);
  if (entries.length === 0) return text;
  return entries.reduce(
    (result, entry) => result.split(entry.wrong).join(entry.right),
    text
  );
}

interface MeetingNotes {
  summary_context?: Partial<SummaryContext> | null;
  speaker_names?: Record<string, string> | null;
}

export function normaliseSummaryContext(raw: unknown): SummaryContext {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_SUMMARY_CONTEXT };
  const value = raw as Record<string, unknown>;
  const read = (key: keyof SummaryContext): string =>
    typeof value[key] === 'string' ? (value[key] as string) : '';
  return {
    topics: read('topics'),
    participants: read('participants'),
    background: read('background'),
    references: read('references'),
    glossary: read('glossary'),
  };
}

export function hasSummaryContext(context: SummaryContext): boolean {
  return Object.values(context).some((value) => value.trim().length > 0);
}

/**
 * Turns the dialog fields into the `custom_prompt` string the backend injects
 * as `<user_context>`. Empty fields are omitted; an all-empty context yields ''.
 */
export function composeSummaryContextPrompt(
  context: SummaryContext,
  speakers: SpeakerInfo[] = []
): string {
  const sections: string[] = [];

  const push = (title: string, value: string) => {
    const trimmed = value.trim();
    if (trimmed) sections.push(`## ${title}\n${trimmed}`);
  };

  push('会议背景与重点要求', context.background);
  push('关键主题', context.topics);
  push('参会人/讨论人员', context.participants);
  push('参考材料', context.references);

  const glossary = parseGlossary(context.glossary);
  if (glossary.length > 0) {
    const lines = glossary.map((entry) => `- 「${entry.wrong}」应为「${entry.right}」`);
    sections.push(
      `## 术语纠正\n转录可能有语音识别错误，请在摘要中统一使用正确术语：\n${lines.join('\n')}`
    );
  }

  const roster = speakers
    .map((speaker) =>
      speaker.name ? `- ${speaker.name}（说话人 ${speaker.speaker_id}）` : null
    )
    .filter((line): line is string => line !== null);
  if (roster.length > 0) {
    sections.push(`## 说话人对照\n${roster.join('\n')}`);
  }

  return sections.join('\n\n');
}

export async function readMeetingNotes(meetingId: string): Promise<MeetingNotes> {
  const notes = await invoke<MeetingNotes | null>('api_get_meeting_notes', { meetingId });
  return notes ?? {};
}

export async function readSummaryContext(meetingId: string): Promise<SummaryContext> {
  const notes = await readMeetingNotes(meetingId);
  return normaliseSummaryContext(notes.summary_context);
}

export async function saveSummaryContext(
  meetingId: string,
  context: SummaryContext
): Promise<void> {
  await invoke('api_save_meeting_notes', {
    meetingId,
    patch: { summary_context: context },
  });
}

export async function readSpeakerNames(meetingId: string): Promise<Record<string, string>> {
  const notes = await readMeetingNotes(meetingId);
  return notes.speaker_names ?? {};
}

export async function listMeetingSpeakers(meetingId: string): Promise<SpeakerInfo[]> {
  return invoke<SpeakerInfo[]>('api_list_meeting_speakers', { meetingId });
}

export async function renameSpeaker(
  meetingId: string,
  speakerId: string,
  name: string | null
): Promise<SpeakerInfo[]> {
  return invoke<SpeakerInfo[]>('api_rename_speaker', { meetingId, speakerId, name });
}
