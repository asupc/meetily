import { describe, expect, test } from 'bun:test';
import {
  composeSummaryContextPrompt,
  EMPTY_SUMMARY_CONTEXT,
  hasSummaryContext,
  normaliseSummaryContext,
} from '../../src/lib/meeting-notes';

describe('normaliseSummaryContext', () => {
  test('fills missing and non-string fields with empty values', () => {
    expect(normaliseSummaryContext(null)).toEqual(EMPTY_SUMMARY_CONTEXT);
    expect(normaliseSummaryContext({ topics: 'Q4', participants: 42 })).toEqual({
      topics: 'Q4',
      participants: '',
      background: '',
      references: '',
      referenceFiles: [],
    });
  });

  test('normalises reference_files and drops entries without a path', () => {
    expect(
      normaliseSummaryContext({
        reference_files: [
          { path: 'D:/docs/PRD.docx', name: 'PRD.docx' },
          { path: '', name: 'broken' },
          { path: 'D:/docs/spec.md' },
        ],
      }).referenceFiles
    ).toEqual([
      { path: 'D:/docs/PRD.docx', name: 'PRD.docx' },
      { path: 'D:/docs/spec.md', name: 'D:/docs/spec.md' },
    ]);
  });

  test('ignores a legacy glossary field', () => {
    const context = normaliseSummaryContext({ topics: 'Q4', glossary: 'A => B' });
    expect(context).not.toHaveProperty('glossary');
    expect(context.topics).toBe('Q4');
  });

  test('keeps a legacy references string without inventing file paths', () => {
    const context = normaliseSummaryContext({ references: 'D:/old.pdf', glossary: 'A => B' });
    expect(context.references).toBe('D:/old.pdf');
    expect(context.referenceFiles).toEqual([]);
  });
});

describe('hasSummaryContext', () => {
  test('treats whitespace-only context as empty', () => {
    expect(hasSummaryContext(EMPTY_SUMMARY_CONTEXT)).toBe(false);
    expect(hasSummaryContext({ ...EMPTY_SUMMARY_CONTEXT, topics: '   ' })).toBe(false);
    expect(hasSummaryContext({ ...EMPTY_SUMMARY_CONTEXT, topics: 'Q4' })).toBe(true);
  });

  test('counts reference files as content', () => {
    expect(
      hasSummaryContext({
        ...EMPTY_SUMMARY_CONTEXT,
        referenceFiles: [{ path: 'D:/a.txt', name: 'a.txt' }],
      })
    ).toBe(true);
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

  test('inlines reference file contents and the correction instruction', () => {
    const prompt = composeSummaryContextPrompt(
      { ...EMPTY_SUMMARY_CONTEXT, topics: 'Q4' },
      [],
      [
        {
          path: 'D:/docs/PRD.docx',
          name: 'PRD.docx',
          text: '产品名为 WaferMap',
          chars: 8,
          truncated: false,
          error: null,
        },
        {
          path: 'D:/docs/broken.pdf',
          name: 'broken.pdf',
          text: '',
          chars: 0,
          truncated: false,
          error: '未提取到文本',
        },
      ]
    );
    expect(prompt).toContain('## 参考材料');
    expect(prompt).toContain('### PRD.docx\n产品名为 WaferMap');
    expect(prompt).toContain('纠正语音识别造成的错词');
    // Files that failed extraction are not injected.
    expect(prompt).not.toContain('broken.pdf');
  });

  test('appends named speakers as a roster', () => {
    const prompt = composeSummaryContextPrompt(EMPTY_SUMMARY_CONTEXT, [
      { speaker_id: '1', name: '张三', segment_count: 3, first_start_seconds: 0 },
      { speaker_id: '2', name: null, segment_count: 2, first_start_seconds: 12 },
    ]);
    expect(prompt).toContain('## 说话人对照');
    expect(prompt).toContain('- 张三（说话人 1）');
    expect(prompt).not.toContain('说话人 2');
  });
});
