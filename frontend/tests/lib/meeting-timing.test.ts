import { describe, expect, test } from 'bun:test';
import {
  formatDurationSeconds,
  formatLocalDateTime,
  normaliseTranscriptionTiming,
  resolveSummaryDurationSeconds,
} from '../../src/lib/meeting-timing';

describe('meeting timing helpers', () => {
  test('formatLocalDateTime formats valid ISO strings and rejects invalid ones', () => {
    expect(formatLocalDateTime(null)).toBeNull();
    expect(formatLocalDateTime('')).toBeNull();
    expect(formatLocalDateTime('not-a-date')).toBeNull();
    const formatted = formatLocalDateTime('2026-12-24T07:43:05Z');
    expect(formatted).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    const expected = new Date('2026-12-24T07:43:05Z');
    expect(formatted).toContain(String(expected.getHours()).padStart(2, '0'));
  });

  test('formatDurationSeconds formats sub-minute, minute and hour spans', () => {
    expect(formatDurationSeconds(null)).toBeNull();
    expect(formatDurationSeconds(-1)).toBeNull();
    expect(formatDurationSeconds(Number.NaN)).toBeNull();
    expect(formatDurationSeconds(0)).toBe('0 秒');
    expect(formatDurationSeconds(32.45)).toBe('32.5 秒');
    expect(formatDurationSeconds(45)).toBe('45 秒');
    expect(formatDurationSeconds(60)).toBe('1 分');
    expect(formatDurationSeconds(83)).toBe('1 分 23 秒');
    expect(formatDurationSeconds(3600)).toBe('1 小时');
    expect(formatDurationSeconds(3900)).toBe('1 小时 5 分');
  });

  test('normaliseTranscriptionTiming validates shape and fields', () => {
    expect(normaliseTranscriptionTiming(null)).toBeNull();
    expect(normaliseTranscriptionTiming({})).toBeNull();
    expect(normaliseTranscriptionTiming({ completed_at: 'invalid' })).toBeNull();

    const valid = normaliseTranscriptionTiming({
      completed_at: '2026-12-24T07:42:10.123Z',
      duration_seconds: 83.2,
    });
    expect(valid).toEqual({ completed_at: '2026-12-24T07:42:10.123Z', duration_seconds: 83.2 });

    const withoutDuration = normaliseTranscriptionTiming({
      completed_at: '2026-12-24T07:42:10.123Z',
      duration_seconds: -5,
    });
    expect(withoutDuration).toEqual({
      completed_at: '2026-12-24T07:42:10.123Z',
      duration_seconds: null,
    });
  });

  test('resolveSummaryDurationSeconds prefers processingTime and falls back to end - start', () => {
    expect(resolveSummaryDurationSeconds(null)).toBeNull();
    expect(
      resolveSummaryDurationSeconds({
        start: '2026-12-24T07:42:00Z',
        end: '2026-12-24T07:43:00Z',
        processingTime: 32.5,
      })
    ).toBe(32.5);
    expect(
      resolveSummaryDurationSeconds({
        start: '2026-12-24T07:42:00Z',
        end: '2026-12-24T07:43:00Z',
        processingTime: 0,
      })
    ).toBe(0);
    expect(
      resolveSummaryDurationSeconds({
        start: '2026-12-24T07:42:00Z',
        end: '2026-12-24T07:43:00Z',
        processingTime: null,
      })
    ).toBe(60);
    expect(
      resolveSummaryDurationSeconds({ start: null, end: null, processingTime: null })
    ).toBeNull();
  });
});
