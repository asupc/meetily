export interface AutoSummaryInputs {
  /** Whether the user came from the recording flow (`source=recording`). */
  fromRecording: boolean;
  /** The user's "auto-generate summaries" setting. */
  isAutoSummary: boolean;
  /** Whether a summary model is configured and usable. */
  hasModel: boolean;
  /** Whether the meeting has any transcripts. */
  hasTranscripts: boolean;
  /** Current summary status; only `idle` may start a fresh generation. */
  summaryStatus: 'idle' | 'processing' | 'summarizing' | 'regenerating' | 'completed' | 'error';
}

/**
 * Decides whether opening a meeting should automatically start summary
 * generation.
 *
 * Auto-generation is opt-in: it requires the user to have enabled the setting,
 * the meeting to be reached from the recording flow, a configured model, some
 * transcripts, and an idle summary state. With the default (disabled) setting
 * this always returns false.
 */
export function shouldAutoGenerateSummary(inputs: AutoSummaryInputs): boolean {
  return (
    inputs.isAutoSummary &&
    inputs.fromRecording &&
    inputs.hasModel &&
    inputs.hasTranscripts &&
    inputs.summaryStatus === 'idle'
  );
}
