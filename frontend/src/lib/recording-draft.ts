import { invoke } from '@tauri-apps/api/core';
import {
  EMPTY_SUMMARY_CONTEXT,
  hasMeetingTerminology,
  hasSummaryContext,
  saveMeetingTerminology,
  saveSummaryContext,
  type ReferenceFileRef,
  type SummaryContext,
} from '@/lib/meeting-notes';

export interface RecordingMeetingDraft {
  title: string;
  topics: string;
  participants: string;
  background: string;
  references: string;
  referenceFiles: ReferenceFileRef[];
  selectedIndustries: string[];
  customTerms: string;
  terminologyTouched: boolean;
}

export const EMPTY_RECORDING_DRAFT: RecordingMeetingDraft = {
  title: '',
  topics: '',
  participants: '',
  background: '',
  references: '',
  referenceFiles: [],
  selectedIndustries: [],
  customTerms: '',
  terminologyTouched: false,
};

const STORAGE_KEY = 'meetily.recording_meeting_draft.v1';

export function loadRecordingDraft(): RecordingMeetingDraft {
  if (typeof window === 'undefined') return { ...EMPTY_RECORDING_DRAFT };
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...EMPTY_RECORDING_DRAFT };
    const parsed = JSON.parse(raw) as Partial<RecordingMeetingDraft>;
    return {
      title: typeof parsed.title === 'string' ? parsed.title : '',
      topics: typeof parsed.topics === 'string' ? parsed.topics : '',
      participants: typeof parsed.participants === 'string' ? parsed.participants : '',
      background: typeof parsed.background === 'string' ? parsed.background : '',
      references: typeof parsed.references === 'string' ? parsed.references : '',
      referenceFiles: Array.isArray(parsed.referenceFiles)
        ? parsed.referenceFiles.filter(
            (f): f is ReferenceFileRef =>
              Boolean(f && typeof f.path === 'string' && typeof f.name === 'string')
          )
        : [],
      selectedIndustries: Array.isArray(parsed.selectedIndustries)
        ? parsed.selectedIndustries.filter((id): id is string => typeof id === 'string')
        : [],
      customTerms: typeof parsed.customTerms === 'string' ? parsed.customTerms : '',
      terminologyTouched: Boolean(parsed.terminologyTouched),
    };
  } catch {
    return { ...EMPTY_RECORDING_DRAFT };
  }
}

export function saveRecordingDraft(draft: RecordingMeetingDraft): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch (err) {
    console.warn('Failed to persist recording meeting draft in sessionStorage:', err);
  }
}

export function clearRecordingDraft(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function hasRecordingDraftContent(draft: RecordingMeetingDraft): boolean {
  return (
    draft.title.trim().length > 0
    || draft.topics.trim().length > 0
    || draft.participants.trim().length > 0
    || draft.background.trim().length > 0
    || draft.references.trim().length > 0
    || draft.referenceFiles.length > 0
    || (draft.terminologyTouched && (draft.selectedIndustries.length > 0 || draft.customTerms.trim().length > 0))
  );
}

/**
 * Persists any user-entered recording workbench metadata (title, summary context,
 * and per-meeting terminology) into the saved meeting record.
 */
export async function persistRecordingDraftToMeeting(
  meetingId: string,
  draft: RecordingMeetingDraft,
  options: { updateTitle?: boolean } = {}
): Promise<{ savedTitle: string | null; savedContext: boolean; savedTerminology: boolean }> {
  const trimmedTitle = draft.title.trim();
  let savedTitle: string | null = null;

  if (options.updateTitle && trimmedTitle) {
    try {
      await invoke('api_save_meeting_title', {
        meetingId,
        title: trimmedTitle,
      });
      savedTitle = trimmedTitle;
    } catch (err) {
      console.warn('Failed to update meeting title from recording draft:', err);
    }
  }

  // If user filled title but left topics blank, seed topics with title so AI summary
  // and terminology proofreading know the meeting's main theme automatically.
  const summaryContext: SummaryContext = {
    ...EMPTY_SUMMARY_CONTEXT,
    topics: draft.topics.trim() || trimmedTitle,
    participants: draft.participants.trim(),
    background: draft.background.trim(),
    references: draft.references.trim(),
    referenceFiles: draft.referenceFiles,
  };

  let savedContext = false;
  if (hasSummaryContext(summaryContext)) {
    try {
      await saveSummaryContext(meetingId, summaryContext);
      savedContext = true;
    } catch (err) {
      console.warn('Failed to save summary context from recording draft:', err);
    }
  }

  const terminology = {
    selectedIndustries: draft.selectedIndustries,
    customTerms: draft.customTerms.trim(),
  };

  let savedTerminology = false;
  if (hasMeetingTerminology(terminology)) {
    try {
      await saveMeetingTerminology(meetingId, terminology);
      savedTerminology = true;
    } catch (err) {
      console.warn('Failed to save terminology context from recording draft:', err);
    }
  }

  return { savedTitle, savedContext, savedTerminology };
}
