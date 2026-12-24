import React from 'react';
import { afterAll, expect, mock, test } from 'bun:test';
import { act, create, ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import {
  DEFAULT_TERMINOLOGY_PREFERENCES,
  INDUSTRY_PRESETS,
  TerminologyPreferences,
} from '../../src/lib/terminology-preferences';

const originalDialog = { ...(await import('../../src/components/ui/dialog')) };

mock.module('../../src/components/ui/dialog', () => ({
  Dialog: ({
    open,
    children,
  }: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    children: React.ReactNode;
  }) => (open ? <div data-testid="mock-dialog">{children}</div> : null),
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));

const { TerminologySelector } = await import('../../src/components/TerminologySelector');

afterAll(() => {
  mock.module('../../src/components/ui/dialog', () => originalDialog);
});

function collectText(node: ReactTestInstance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map((child) => collectText(child as ReactTestInstance | string)).join('');
}

test('TerminologySelector 支持按行业打开术语预览、搜索并直接切换选用状态', async () => {
  const onChange = mock((_next: TerminologyPreferences) => {});
  let renderer: ReactTestRenderer;

  await act(async () => {
    renderer = create(
      <TerminologySelector
        value={{
          ...DEFAULT_TERMINOLOGY_PREFERENCES,
          selectedIndustries: ['semiconductor'],
        }}
        onChange={onChange}
      />
    );
  });

  const initialText = JSON.stringify(renderer!.toJSON());
  expect(initialText).toContain('预览全部词表');
  expect(initialText).toContain('汽车与新能源');
  expect(initialText).not.toContain('行业术语词库预览');

  // Click preview button specifically for "汽车与新能源"
  const autoPreviewBtn = renderer!.root.findByProps({
    'aria-label': '预览 汽车与新能源 术语词表',
  });
  await act(async () => {
    autoPreviewBtn.props.onClick();
  });

  // Previewing should NOT toggle industry selection
  expect(onChange).not.toHaveBeenCalled();

  const dialogNode = renderer!.root.findByProps({ 'data-testid': 'mock-dialog' });
  const dialogText = collectText(dialogNode);
  expect(dialogText).toContain('行业术语词库预览');
  expect(dialogText).toContain('电动化与三电系统');
  expect(dialogText).toContain('ADAS');
  expect(dialogText).toContain('ISO26262');

  // Search for a term that lives in a different industry ("Kubernetes")
  const searchInput = dialogNode.findByType('input');
  await act(async () => {
    searchInput.props.onChange({ target: { value: 'Kubernetes' } });
  });

  const searchedText = collectText(dialogNode);
  expect(searchedText).toContain('以下行业包含匹配词条');
  expect(searchedText).toContain('软件与互联网研发');

  // Clear search back to automotive
  await act(async () => {
    searchInput.props.onChange({ target: { value: '' } });
  });

  // Toggle selection directly inside the preview dialog ("选用该行业")
  const selectInsidePreviewBtn = dialogNode
    .findAllByType('button')
    .find((btn) => collectText(btn).includes('选用该行业'));
  expect(selectInsidePreviewBtn).toBeDefined();

  await act(async () => {
    selectInsidePreviewBtn!.props.onClick();
  });

  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange.mock.calls[0][0].selectedIndustries).toEqual(['semiconductor', 'automotive']);

  await act(async () => renderer!.unmount());
});

test('TerminologySelector 紧凑模式也为每个行业提供独立预览按钮', async () => {
  let renderer: ReactTestRenderer;

  await act(async () => {
    renderer = create(
      <TerminologySelector
        value={DEFAULT_TERMINOLOGY_PREFERENCES}
        onChange={() => {}}
        showAutoToggle={false}
        compact={true}
      />
    );
  });

  for (const preset of INDUSTRY_PRESETS) {
    const previewBtn = renderer!.root.findByProps({
      'aria-label': `预览 ${preset.name} 术语词表`,
    });
    expect(previewBtn).toBeDefined();
  }

  await act(async () => renderer!.unmount());
});
