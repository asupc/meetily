import React from 'react';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { SummaryTemplateDetails, SummaryTemplateInfo } from '../../src/lib/summary-templates';

const originalDialog = { ...(await import('../../src/components/ui/dialog')) };
const originalSelect = { ...(await import('../../src/components/ui/select')) };
const originalTauriCore = { ...(await import('@tauri-apps/api/core')) };

const mockTemplates: Record<string, SummaryTemplateDetails> = {
  standard_meeting: {
    id: 'standard_meeting',
    name: '标准会议纪要',
    description: '适用于日常工作与技术沟通的完整会议纪要',
    sections: ['会议概览', '行动项'],
    section_items: [
      {
        title: '会议概览',
        instruction: '用 2-3 句话概括会议主题与结论',
        format: 'paragraph',
      },
      {
        title: '行动项',
        instruction: '列出负责人与截止时间',
        format: 'list',
        item_format: '| 负责人 | 待办事项 | 截止时间 |\n| --- | --- | --- |',
      },
    ],
    markdown_preview: '# [AI 自动生成的会议标题]\n\n## 会议概览',
    is_builtin: true,
    is_customized: false,
  },
  custom_weekly: {
    id: 'custom_weekly',
    name: '团队周报模板',
    description: '每周团队进展与下周计划',
    sections: ['本周完成'],
    section_items: [
      {
        title: '本周完成',
        instruction: '列出已完成事项',
        format: 'list',
      },
    ],
    markdown_preview: '# [AI 自动生成的会议标题]\n\n## 本周完成',
    is_builtin: false,
    is_customized: true,
  },
};

const invokeMock = mock(async (cmd: string, args?: Record<string, unknown>) => {
  if (cmd === 'api_list_templates') {
    const list: SummaryTemplateInfo[] = Object.values(mockTemplates).map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      is_builtin: t.is_builtin,
      is_customized: t.is_customized,
      section_count: t.section_items.length,
    }));
    return list;
  }
  if (cmd === 'api_get_template_details') {
    const id = String(args?.templateId || '');
    return mockTemplates[id];
  }
  if (cmd === 'api_save_template') {
    const tpl = args?.template as {
      name: string;
      description: string;
      sections: SummaryTemplateDetails['section_items'];
    };
    const id = (args?.templateId as string | null) || 'custom_new_1';
    const saved: SummaryTemplateDetails = {
      id,
      name: tpl.name,
      description: tpl.description,
      sections: tpl.sections.map((s) => s.title),
      section_items: tpl.sections,
      markdown_preview: '# [AI 自动生成的会议标题]',
      is_builtin: id === 'standard_meeting',
      is_customized: true,
    };
    mockTemplates[id] = saved;
    return saved;
  }
  if (cmd === 'api_delete_template') {
    const id = String(args?.templateId || '');
    delete mockTemplates[id];
    return id;
  }
  return null;
});

mock.module('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));

mock.module('../../src/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open?: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="template-dialog">{children}</div> : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));

mock.module('../../src/components/ui/select', () => ({
  Select: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectValue: () => <span />,
}));

const { SummaryTemplateManagerDialog } = await import(
  '../../src/components/SummaryTemplateManagerDialog'
);

beforeEach(() => {
  invokeMock.mockClear();
});

afterAll(() => {
  mock.module('../../src/components/ui/dialog', () => originalDialog);
  mock.module('../../src/components/ui/select', () => originalSelect);
  mock.module('@tauri-apps/api/core', () => originalTauriCore);
});

function collectText(node: ReactTestInstance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map((child) => collectText(child as ReactTestInstance | string)).join('');
}

test('SummaryTemplateManagerDialog 展示结构化框架预览并支持编辑保存自定义模板', async () => {
  let renderer: ReactTestRenderer;

  await act(async () => {
    renderer = create(
      <SummaryTemplateManagerDialog
        open={true}
        onOpenChange={() => {}}
        initialTemplateId="standard_meeting"
        initialMode="preview"
      />
    );
  });

  // Wait for async effects to flush
  await act(async () => {
    await Promise.resolve();
  });

  const dialog = renderer!.root.findByProps({ 'data-testid': 'template-dialog' });
  const previewText = collectText(dialog);

  // Visual outline renders title, sections, table headers, and LLM instructions
  expect(previewText).toContain('标准会议纪要');
  expect(previewText).toContain('# [AI 自动生成的会议标题]');
  expect(previewText).toContain('会议概览');
  expect(previewText).toContain('行动项');
  expect(previewText).toContain('负责人');
  expect(previewText).toContain('待办事项');
  expect(previewText).toContain('截止时间');
  expect(previewText).toContain('列出负责人与截止时间');

  // Switch to creating a new custom template
  const createBtn = dialog
    .findAllByType('button')
    .find((btn) => collectText(btn).includes('新建自定义模板'));
  expect(createBtn).toBeDefined();

  await act(async () => {
    createBtn!.props.onClick();
  });

  const nameInput = dialog.findByProps({ id: 'tpl-name' });
  await act(async () => {
    nameInput.props.onChange({ target: { value: '产品评审专属模板' } });
  });

  // Save the newly created custom template
  const saveBtn = dialog
    .findAllByType('button')
    .find((btn) => collectText(btn).includes('保存自定义模板'));
  expect(saveBtn).toBeDefined();

  await act(async () => {
    await saveBtn!.props.onClick();
  });

  const saveCall = invokeMock.mock.calls.find(([cmd]) => cmd === 'api_save_template');
  expect(saveCall).toBeDefined();
  expect((saveCall?.[1] as { templateId: string | null }).templateId).toBeNull();
  expect(
    (saveCall?.[1] as { template: { name: string } }).template.name
  ).toBe('产品评审专属模板');

  await act(async () => renderer!.unmount());
});
