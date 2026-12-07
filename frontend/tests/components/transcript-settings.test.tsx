import React from 'react';
import { afterAll, expect, mock, test } from 'bun:test';
import { act, create } from 'react-test-renderer';

const originalWhisperManager = { ...await import('../../src/components/WhisperModelManager') };
const originalParakeetManager = { ...await import('../../src/components/ParakeetModelManager') };
const originalSelect = { ...await import('../../src/components/ui/select') };

const whisperManager = mock(({ selectedModel }: { selectedModel?: string }) => (
  <div>Whisper 模型列表：{selectedModel || '未选择'}</div>
));
const parakeetManager = mock(() => <div>Parakeet 模型列表</div>);
mock.module('../../src/components/WhisperModelManager', () => ({ ModelManager: whisperManager }));
mock.module('../../src/components/ParakeetModelManager', () => ({ ParakeetModelManager: parakeetManager }));
mock.module('../../src/components/ui/select', () => ({
  Select: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder}</span>,
}));

const { TranscriptSettings } = await import('../../src/components/TranscriptSettings');
afterAll(() => {
  mock.module('../../src/components/WhisperModelManager', () => originalWhisperManager);
  mock.module('../../src/components/ParakeetModelManager', () => originalParakeetManager);
  mock.module('../../src/components/ui/select', () => originalSelect);
});

test('Transcript Model 仅显示 Whisper，旧 Parakeet 配置也展示 Whisper 模型管理器', async () => {
  let renderer;
  await act(async () => {
    renderer = create(
      <TranscriptSettings
        transcriptModelConfig={{ provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' }}
        setTranscriptModelConfig={() => {}}
      />,
    );
  });

  const text = JSON.stringify(renderer!.toJSON());
  expect(text).toContain('本地 Whisper（高精度，支持中文）');
  expect(text).toContain('Whisper 模型列表：');
  expect(text).toContain('未选择');
  expect(text).not.toContain('Parakeet');
  expect(whisperManager).toHaveBeenCalledTimes(1);
  expect(parakeetManager).not.toHaveBeenCalled();
  await act(async () => renderer!.unmount());
});
