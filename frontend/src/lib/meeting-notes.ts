import { invoke } from '@tauri-apps/api/core';
import type { SpeakerInfo } from '@/types';

/** A reference document the user attached by path (content is read at generation time). */
export interface ReferenceFileRef {
  path: string;
  name: string;
}

/** Extracted text for one reference file, as returned by the backend. */
export interface ReferenceFileText {
  path: string;
  name: string;
  text: string;
  chars: number;
  truncated: boolean;
  error: string | null;
}

/** Structured context the user fills in before generating a summary. */
export interface SummaryContext {
  topics: string;
  participants: string;
  background: string;
  references: string;
  referenceFiles: ReferenceFileRef[];
}

export const EMPTY_SUMMARY_CONTEXT: SummaryContext = {
  topics: '',
  participants: '',
  background: '',
  references: '',
  referenceFiles: [],
};

export interface MeetingTerminologyContext {
  selectedIndustries: string[];
  customTerms: string;
}

export const EMPTY_MEETING_TERMINOLOGY: MeetingTerminologyContext = {
  selectedIndustries: [],
  customTerms: '',
};

interface MeetingNotes {
  summary_context?: Partial<SummaryContext> | null;
  terminology_context?: {
    selected_industries?: string[] | null;
    custom_terms?: string | null;
  } | null;
  speaker_names?: Record<string, string> | null;
}

function normaliseReferenceFiles(raw: unknown): ReferenceFileRef[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const value = item as Record<string, unknown>;
      const path = typeof value.path === 'string' ? value.path : '';
      const name = typeof value.name === 'string' ? value.name : '';
      if (!path) return null;
      return { path, name: name || path };
    })
    .filter((entry): entry is ReferenceFileRef => entry !== null);
}

export function normaliseSummaryContext(raw: unknown): SummaryContext {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_SUMMARY_CONTEXT };
  const value = raw as Record<string, unknown>;
  const read = (key: 'topics' | 'participants' | 'background' | 'references'): string =>
    typeof value[key] === 'string' ? (value[key] as string) : '';
  return {
    topics: read('topics'),
    participants: read('participants'),
    background: read('background'),
    references: read('references'),
    referenceFiles: normaliseReferenceFiles(value.reference_files),
  };
}

export function hasSummaryContext(context: SummaryContext): boolean {
  return (
    context.topics.trim().length > 0
    || context.participants.trim().length > 0
    || context.background.trim().length > 0
    || context.references.trim().length > 0
    || context.referenceFiles.length > 0
  );
}

/**
 * Turns the dialog fields and extracted reference texts into the
 * `custom_prompt` string the backend injects as `<user_context>`.
 *
 * Empty fields are omitted; an all-empty context yields ''. Reference file
 * contents are listed under `## 参考材料` and the model is instructed to use
 * them to correct speech-recognition errors.
 */
export function composeSummaryContextPrompt(
  context: SummaryContext,
  speakers: SpeakerInfo[] = [],
  referenceTexts: ReferenceFileText[] = []
): string {
  const sections: string[] = [];

  const push = (title: string, value: string) => {
    const trimmed = value.trim();
    if (trimmed) sections.push(`## ${title}\n${trimmed}`);
  };

  push('会议背景与重点要求', context.background);
  push('关键主题', context.topics);
  push('参会人/讨论人员', context.participants);
  push('参考材料说明', context.references);

  const usableTexts = referenceTexts.filter(
    (file) => !file.error && file.text.trim().length > 0
  );
  if (usableTexts.length > 0) {
    const files = usableTexts
      .map((file) => `### ${file.name}\n${file.text.trim()}`)
      .join('\n\n');
    sections.push(`## 参考材料\n${files}`);
    sections.push(
      '请根据以上参考材料纠正语音识别造成的错词，并在摘要中统一使用参考材料里的正确术语。'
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

/** Opens a multi-select dialog and returns the chosen files. */
export async function selectReferenceFiles(): Promise<ReferenceFileRef[]> {
  return invoke<ReferenceFileRef[]>('select_reference_files');
}

/** Reads and extracts text from previously selected files. */
export async function readReferenceFiles(paths: string[]): Promise<ReferenceFileText[]> {
  if (paths.length === 0) return [];
  return invoke<ReferenceFileText[]>('read_reference_files', { paths });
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
    patch: {
      summary_context: {
        topics: context.topics,
        participants: context.participants,
        background: context.background,
        references: context.references,
        reference_files: context.referenceFiles.map((file) => ({
          path: file.path,
          name: file.name,
        })),
      },
    },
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

export function normaliseMeetingTerminology(raw: unknown): MeetingTerminologyContext {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_MEETING_TERMINOLOGY };
  const value = raw as Record<string, unknown>;
  const rawIndustries = value.selected_industries ?? value.selectedIndustries;
  const rawTerms = value.custom_terms ?? value.customTerms;
  return {
    selectedIndustries: Array.isArray(rawIndustries)
      ? rawIndustries.filter((id): id is string => typeof id === 'string')
      : [],
    customTerms: typeof rawTerms === 'string' ? rawTerms : '',
  };
}

export function hasMeetingTerminology(terminology: MeetingTerminologyContext): boolean {
  return (
    terminology.selectedIndustries.length > 0
    || terminology.customTerms.trim().length > 0
  );
}

export async function readMeetingTerminology(
  meetingId: string
): Promise<MeetingTerminologyContext> {
  const notes = await readMeetingNotes(meetingId);
  return normaliseMeetingTerminology(notes.terminology_context);
}

export async function saveMeetingTerminology(
  meetingId: string,
  terminology: MeetingTerminologyContext
): Promise<void> {
  await invoke('api_save_meeting_notes', {
    meetingId,
    patch: {
      terminology_context: {
        selected_industries: terminology.selectedIndustries,
        custom_terms: terminology.customTerms,
      },
    },
  });
}

/**
 * Formats a concise meeting context block (topics, participants, background,
 * references) for LLM terminology proofreading.
 */
export function composeProofreadMeetingContext(context: SummaryContext): string {
  const lines: string[] = [];
  const push = (label: string, value: string) => {
    const trimmed = value.trim();
    if (trimmed) lines.push(`${label}：${trimmed}`);
  };
  push('关键主题', context.topics);
  push('参会人/讨论人员', context.participants);
  push('会议背景与重点', context.background);
  push('参考材料说明', context.references);
  return lines.join('\n');
}
