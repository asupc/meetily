import React from 'react';
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const originalCore = { ...await import('@tauri-apps/api/core') };
const invoke = mock(async (_command: string): Promise<unknown> => []);
mock.module('@tauri-apps/api/core', () => ({ ...originalCore, invoke }));
const { useTranscriptionModels } = await import('../../src/hooks/useTranscriptionModels');
afterAll(() => mock.module('@tauri-apps/api/core', () => originalCore));

let state: ReturnType<typeof useTranscriptionModels>;
let renderer: ReactTestRenderer | undefined;
function View({ config }: { config: { provider: string; model: string } }) {
  state = useTranscriptionModels(config);
  return null;
}

beforeEach(() => invoke.mockReset());
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined;
});

const models = [
  { name: 'large-v3-turbo-q5_0', size_mb: 547, status: 'Available' },
  { name: 'small', size_mb: 466, status: 'Available' },
  { name: 'tiny', size_mb: 74, status: 'Missing' },
];

test('仅查询并列出已下载的 Whisper 模型，旧 Parakeet 配置回退到首个模型', async () => {
  invoke.mockResolvedValue(models);
  await act(async () => {
    renderer = create(<View config={{ provider: 'parakeet', model: 'parakeet-tdt-0.6b-v3-int8' }} />);
  });
  await act(async () => { await state.fetchModels(); });

  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['whisper_get_available_models']);
  expect(state.availableModels.map(model => model.name)).toEqual(['large-v3-turbo-q5_0', 'small']);
  expect(state.selectedModelKey).toBe('whisper:large-v3-turbo-q5_0');
  expect(state.loadingModels).toBe(false);
});

test('已配置且已下载的 Whisper 模型保持选中', async () => {
  invoke.mockResolvedValue(models);
  await act(async () => {
    renderer = create(<View config={{ provider: 'localWhisper', model: 'small' }} />);
  });
  await act(async () => { await state.fetchModels(); });

  expect(state.selectedModelKey).toBe('whisper:small');
});
