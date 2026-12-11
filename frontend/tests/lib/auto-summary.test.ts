import { describe, expect, test } from 'bun:test';
import { shouldAutoGenerateSummary } from '../../src/lib/auto-summary';

const base = {
  fromRecording: true,
  isAutoSummary: true,
  hasModel: true,
  hasTranscripts: true,
  summaryStatus: 'idle' as const,
};

describe('shouldAutoGenerateSummary', () => {
  test('generates only when every precondition holds', () => {
    expect(shouldAutoGenerateSummary(base)).toBe(true);
  });

  test('default disabled setting never auto-generates', () => {
    expect(shouldAutoGenerateSummary({ ...base, isAutoSummary: false })).toBe(false);
  });

  test('not from recording never auto-generates', () => {
    expect(shouldAutoGenerateSummary({ ...base, fromRecording: false })).toBe(false);
  });

  test('missing model or transcripts blocks generation', () => {
    expect(shouldAutoGenerateSummary({ ...base, hasModel: false })).toBe(false);
    expect(shouldAutoGenerateSummary({ ...base, hasTranscripts: false })).toBe(false);
  });

  test('non-idle summary status blocks generation', () => {
    for (const status of ['processing', 'summarizing', 'regenerating', 'completed', 'error'] as const) {
      expect(shouldAutoGenerateSummary({ ...base, summaryStatus: status })).toBe(false);
    }
  });
});
