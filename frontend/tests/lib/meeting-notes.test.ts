import { describe, expect, test } from 'bun:test';
import {
  applyGlossary,
  composeSummaryContextPrompt,
  EMPTY_SUMMARY_CONTEXT,
  hasSummaryContext,
  normaliseSummaryContext,
  parseGlossary,
} from '../../src/lib/meeting-notes';

describe('normaliseSummaryContext', () => {
  test('fills missing and non-string fields with empty strings', () => {
    expect(normaliseSummaryContext(null)).toEqual(EMPTY_SUMMARY_CONTEXT);
    expect(normaliseSummaryContext({ topics: 'Q4', participants: 42 })).toEqual({
      topics: 'Q4',
      participants: '',
      background: '',
      references: '',
      glossary: '',
    });
  });
});

describe('parseGlossary', () => {
  test('parses arrow, equals and tab separators', () => {
    // Longest term first so `WaferMapBin` is replaced before `WaferMap`.
    expect(parseGlossary('WrapperMap => WaferMap\nA = B\nC\tD')).toEqual([
      { wrong: 'WrapperMap', right: 'WaferMap' },
      { wrong: 'A', right: 'B' },
      { wrong: 'C', right: 'D' },
    ]);
  });

  test('ignores malformed lines', () => {
    expect(parseGlossary('no separator\n => empty\nsame => same')).toEqual([]);
  });
});

describe('applyGlossary', () => {
  test('replaces known terms literally and case-sensitively', () => {
    const glossary = 'WrapperMap => WaferMap\nWrapperMapBin => WaferMapBin';
    expect(applyGlossary('WrapperMapBin 与 WrapperMap', glossary)).toBe(
      'WaferMapBin 与 WaferMap'
    );
    expect(applyGlossary('wrappermap', glossary)).toBe('wrappermap');
  });

  test('is a no-op for an empty glossary', () => {
    expect(applyGlossary('unchanged', '')).toBe('unchanged');
  });
});

describe('hasSummaryContext', () => {
  test('treats whitespace-only context as empty', () => {
    expect(hasSummaryContext(EMPTY_SUMMARY_CONTEXT)).toBe(false);
    expect(hasSummaryContext({ ...EMPTY_SUMMARY_CONTEXT, topics: '   ' })).toBe(false);
    expect(hasSummaryContext({ ...EMPTY_SUMMARY_CONTEXT, topics: 'Q4' })).toBe(true);
  });
});

describe('composeSummaryContextPrompt', () => {
  test('returns empty string when nothing is provided', () => {
    expect(composeSummaryContextPrompt(EMPTY_SUMMARY_CONTEXT)).toBe('');
  });

  test('omits empty sections and keeps filled ones', () => {
    const prompt = composeSummaryContextPrompt({
      ...EMPTY_SUMMARY_CONTEXT,
      topics: '增长复盘',
      participants: '张三、李四',
    });
    expect(prompt).toContain('## 关键主题\n增长复盘');
    expect(prompt).toContain('## 参会人/讨论人员\n张三、李四');
    expect(prompt).not.toContain('## 参考材料');
    expect(prompt).not.toContain('## 会议背景');
  });

  test('appends named speakers as a roster', () => {
    const prompt = composeSummaryContextPrompt(EMPTY_SUMMARY_CONTEXT, [
      { speaker_id: '1', name: '张三', segment_count: 3, first_start_seconds: 0 },
      { speaker_id: '2', name: null, segment_count: 2, first_start_seconds: 12 },
    ]);
    expect(prompt).toContain('## 说话人对照');
    expect(prompt).toContain('- 张三（说话人 1）');
    // Unnamed speakers are not listed in the roster.
    expect(prompt).not.toContain('说话人 2');
  });
});
