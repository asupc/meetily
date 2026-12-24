import { describe, expect, test } from 'bun:test';
import {
  buildTemplateMarkdownPreview,
  createNewCustomTemplateDraft,
  getSectionFormatBadge,
  parseMarkdownTableHeaders,
  validateTemplateDraft,
} from '../../src/lib/summary-templates';

describe('summary-templates helpers', () => {
  test('parseMarkdownTableHeaders extracts cleaned column names from pipe tables', () => {
    expect(
      parseMarkdownTableHeaders('| **负责人** | **待办事项** | 截止时间 |\n| --- | --- | --- |')
    ).toEqual(['负责人', '待办事项', '截止时间']);

    expect(parseMarkdownTableHeaders('普通要点格式')).toBeNull();
    expect(parseMarkdownTableHeaders('')).toBeNull();
  });

  test('getSectionFormatBadge distinguishes table, list, paragraph, and string', () => {
    expect(
      getSectionFormatBadge({
        title: '行动项',
        instruction: '列出任务',
        format: 'list',
        item_format: '| 负责人 | 任务 |\n| --- | --- |',
      })
    ).toBe('表格');

    expect(
      getSectionFormatBadge({
        title: '关键决议',
        instruction: '列出决议',
        format: 'list',
      })
    ).toBe('列表');

    expect(
      getSectionFormatBadge({
        title: '背景摘要',
        instruction: '总结背景',
        format: 'paragraph',
      })
    ).toBe('段落');

    expect(
      getSectionFormatBadge({
        title: '日期',
        instruction: 'YYYY-MM-DD',
        format: 'string',
      })
    ).toBe('单行');
  });

  test('buildTemplateMarkdownPreview renders title, sections, and table placeholder row', () => {
    const draft = createNewCustomTemplateDraft();
    const preview = buildTemplateMarkdownPreview(draft);

    expect(preview).toContain('# [AI 自动生成的会议标题]');
    expect(preview).toContain('## 会议概览');
    expect(preview).toContain('## 核心讨论与决议');
    expect(preview).toContain('## 行动项');
    expect(preview).toContain('| 负责人 | 待办事项 | 截止时间 | 备注 |');
    expect(preview).toContain('| 示例内容… | 示例内容… | 示例内容… | 示例内容… |');
  });

  test('validateTemplateDraft catches missing name, description, sections, title, and instruction', () => {
    const valid = createNewCustomTemplateDraft();
    expect(validateTemplateDraft(valid)).toBeNull();

    expect(validateTemplateDraft({ ...valid, name: '   ' })).toContain('模板名称');
    expect(validateTemplateDraft({ ...valid, description: '' })).toContain('模板说明');
    expect(validateTemplateDraft({ ...valid, sections: [] })).toContain('至少保留一个输出章节');
    expect(
      validateTemplateDraft({
        ...valid,
        sections: [{ title: '', instruction: 'ok', format: 'list' }],
      })
    ).toContain('标题不能为空');
    expect(
      validateTemplateDraft({
        ...valid,
        sections: [{ title: '结论', instruction: '   ', format: 'list' }],
      })
    ).toContain('提取/写作指令不能为空');
  });
});
