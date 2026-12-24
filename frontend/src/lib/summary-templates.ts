import { invoke } from '@tauri-apps/api/core';

export type TemplateSectionFormat = 'list' | 'paragraph' | 'string';

export interface TemplateSection {
  title: string;
  instruction: string;
  format: TemplateSectionFormat;
  item_format?: string | null;
  example_item_format?: string | null;
}

export interface SummaryTemplateInfo {
  id: string;
  name: string;
  description: string;
  is_builtin?: boolean;
  is_customized?: boolean;
  section_count?: number;
}

export interface SummaryTemplateDetails {
  id: string;
  name: string;
  description: string;
  sections: string[];
  section_items: TemplateSection[];
  markdown_preview: string;
  is_builtin: boolean;
  is_customized: boolean;
}

export interface SummaryTemplateDraft {
  name: string;
  description: string;
  sections: TemplateSection[];
}

export const SUMMARY_TEMPLATES_UPDATED_EVENT = 'meetily:summary-templates-updated';

export const SECTION_FORMAT_OPTIONS: Array<{
  value: TemplateSectionFormat;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    value: 'list',
    label: '列表 / 表格',
    shortLabel: '列表',
    hint: '适合多条结论、议题拆解、或自定义 Markdown 表格',
  },
  {
    value: 'paragraph',
    label: '段落正文',
    shortLabel: '段落',
    hint: '适合背景概述、核心结论总结或补充备注',
  },
  {
    value: 'string',
    label: '单行文本',
    shortLabel: '单行',
    hint: '适合日期、参会元信息、版本/迭代名称等简短字段',
  },
];

export const TABLE_FORMAT_PRESETS: Array<{ label: string; value: string }> = [
  {
    label: '行动项表格',
    value: '| 负责人 | 待办事项 | 截止时间 | 备注 |\n| --- | --- | --- | --- |',
  },
  {
    label: '风险与对策表格',
    value: '| 风险项 | 影响程度 | 应对措施 | 负责人 |\n| --- | --- | --- | --- |',
  },
  {
    label: '关键决议表格',
    value: '| 决议事项 | 决议结论 | 决策依据 | 生效/时间节点 |\n| --- | --- | --- | --- |',
  },
  {
    label: '接口/需求清单表格',
    value: '| 模块/系统 | 接口或需求项 | 变更说明 | 负责人 |\n| --- | --- | --- | --- |',
  },
];

export function getEffectiveItemFormat(section: TemplateSection): string {
  return (section.item_format ?? section.example_item_format ?? '').trim();
}

/**
 * Parses Markdown pipe-table header cells from a section's `item_format` / `example_item_format`.
 * Returns `null` if the string does not represent a pipe table.
 */
export function parseMarkdownTableHeaders(itemFormat: string): string[] | null {
  const trimmed = itemFormat.trim();
  if (!trimmed || !trimmed.includes('|')) {
    return null;
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const headerLine = lines[0];
  if (!headerLine.includes('|')) return null;

  const cells = headerLine
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim().replace(/^\*\*(.*)\*\*$/, '$1').trim())
    .filter(Boolean);

  return cells.length >= 2 ? cells : null;
}

export function getSectionFormatBadge(section: TemplateSection): string {
  const itemFmt = getEffectiveItemFormat(section);
  if (parseMarkdownTableHeaders(itemFmt)) {
    return '表格';
  }
  if (section.format === 'paragraph') return '段落';
  if (section.format === 'string') return '单行';
  return '列表';
}

export function buildTemplateMarkdownPreview(draft: SummaryTemplateDraft): string {
  const lines: string[] = ['# [AI 自动生成的会议标题]', ''];

  for (const section of draft.sections) {
    const title = section.title.trim() || '未命名章节';
    lines.push(`## ${title}`, '');

    const itemFmt = getEffectiveItemFormat(section);
    if (itemFmt) {
      const headers = parseMarkdownTableHeaders(itemFmt);
      if (headers) {
        lines.push(itemFmt);
        lines.push(`| ${headers.map(() => '示例内容…').join(' | ')} |`);
        lines.push('');
      } else {
        lines.push(`- ${itemFmt}`, '- …', '');
      }
    } else if (section.format === 'list') {
      lines.push('- 要点 1…', '- 要点 2…', '');
    } else if (section.format === 'paragraph') {
      lines.push('> 段落正文（依据会议内容自动生成完整叙述）', '');
    } else {
      lines.push('`[单行字段内容]`', '');
    }
  }

  return lines.join('\n').trimEnd();
}

export function validateTemplateDraft(draft: SummaryTemplateDraft): string | null {
  if (!draft.name.trim()) {
    return '请输入模板名称';
  }
  if (!draft.description.trim()) {
    return '请输入模板说明';
  }
  if (draft.sections.length === 0) {
    return '请至少保留一个输出章节';
  }
  for (let i = 0; i < draft.sections.length; i += 1) {
    const sec = draft.sections[i];
    if (!sec.title.trim()) {
      return `第 ${i + 1} 个章节的标题不能为空`;
    }
    if (!sec.instruction.trim()) {
      return `章节「${sec.title.trim()}」的提取/写作指令不能为空`;
    }
  }
  return null;
}

export function createEmptySection(): TemplateSection {
  return {
    title: '',
    instruction: '',
    format: 'list',
    item_format: null,
  };
}

export function createNewCustomTemplateDraft(): SummaryTemplateDraft {
  return {
    name: '自定义会议纪要',
    description: '按自定义章节框架生成的会议纪要模板。',
    sections: [
      {
        title: '会议概览',
        instruction: '用 2-3 句话概括本次会议的核心主题、背景与主要结论。',
        format: 'paragraph',
        item_format: null,
      },
      {
        title: '核心讨论与决议',
        instruction: '分点整理各议题的讨论要点、达成共识的决定及关键依据。',
        format: 'list',
        item_format: null,
      },
      {
        title: '行动项',
        instruction: '列出后续需要跟进的任务，明确负责人、具体交付物与截止时间。',
        format: 'list',
        item_format: '| 负责人 | 待办事项 | 截止时间 | 备注 |\n| --- | --- | --- | --- |',
      },
    ],
  };
}

export function toDraftFromDetails(details: SummaryTemplateDetails): SummaryTemplateDraft {
  return {
    name: details.name,
    description: details.description,
    sections: details.section_items.map((section) => ({
      title: section.title,
      instruction: section.instruction,
      format:
        section.format === 'paragraph' || section.format === 'string'
          ? section.format
          : 'list',
      item_format: getEffectiveItemFormat(section) || null,
    })),
  };
}

export function notifySummaryTemplatesUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SUMMARY_TEMPLATES_UPDATED_EVENT));
  }
}

export async function listSummaryTemplates(): Promise<SummaryTemplateInfo[]> {
  return invoke<SummaryTemplateInfo[]>('api_list_templates');
}

export async function getSummaryTemplateDetails(
  templateId: string
): Promise<SummaryTemplateDetails> {
  return invoke<SummaryTemplateDetails>('api_get_template_details', {
    templateId,
  });
}

export async function saveSummaryTemplate(
  templateId: string | null,
  draft: SummaryTemplateDraft
): Promise<SummaryTemplateDetails> {
  const payload = {
    name: draft.name.trim(),
    description: draft.description.trim(),
    sections: draft.sections.map((sec) => {
      const itemFmt = getEffectiveItemFormat(sec);
      return {
        title: sec.title.trim(),
        instruction: sec.instruction.trim(),
        format: sec.format,
        ...(itemFmt ? { item_format: itemFmt } : {}),
      };
    }),
  };

  const saved = await invoke<SummaryTemplateDetails>('api_save_template', {
    templateId: templateId && templateId.trim() ? templateId.trim() : null,
    template: payload,
  });
  notifySummaryTemplatesUpdated();
  return saved;
}

export async function deleteSummaryTemplate(templateId: string): Promise<string> {
  const deletedId = await invoke<string>('api_delete_template', { templateId });
  notifySummaryTemplatesUpdated();
  return deletedId;
}

export async function resetSummaryTemplate(
  templateId: string
): Promise<SummaryTemplateDetails> {
  const restored = await invoke<SummaryTemplateDetails>('api_reset_template', {
    templateId,
  });
  notifySummaryTemplatesUpdated();
  return restored;
}

export async function duplicateSummaryTemplate(
  sourceTemplateId: string,
  newName?: string
): Promise<SummaryTemplateDetails> {
  const created = await invoke<SummaryTemplateDetails>('api_duplicate_template', {
    sourceTemplateId,
    newName: newName?.trim() || null,
  });
  notifySummaryTemplatesUpdated();
  return created;
}
