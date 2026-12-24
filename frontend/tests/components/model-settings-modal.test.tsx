import React from 'react';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { act, create, ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { ModelConfig } from '../../src/services/configService';

const originalTauriCore = { ...(await import('@tauri-apps/api/core')) };

const invokeMock = mock(async (cmd: string, _args?: Record<string, unknown>): Promise<unknown> => {
  if (cmd === 'api_save_custom_openai_config') {
    return { status: 'success', message: '自定义模型配置已保存' };
  }
  if (cmd === 'api_test_custom_openai_connection') {
    return { status: 'success', message: '连接成功' };
  }
  return null;
});

mock.module('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));

const { ModelSettingsModal, previewResolvedEndpointUrl } = await import(
  '../../src/components/ModelSettingsModal'
);

beforeEach(() => {
  invokeMock.mockClear();
});

afterAll(() => {
  mock.module('@tauri-apps/api/core', () => originalTauriCore);
});

function collectText(node: ReactTestInstance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map((child) => collectText(child as ReactTestInstance | string)).join('');
}

test('previewResolvedEndpointUrl 自动拼接 OpenAI 与 Anthropic 请求路径', () => {
  expect(previewResolvedEndpointUrl('openai', 'https://api.example.com/v1/')).toBe(
    'https://api.example.com/v1/chat/completions'
  );
  expect(
    previewResolvedEndpointUrl('openai', 'https://api.example.com/v1/chat/completions')
  ).toBe('https://api.example.com/v1/chat/completions');
  expect(previewResolvedEndpointUrl('anthropic', 'https://api.anthropic.com')).toBe(
    'https://api.anthropic.com/v1/messages'
  );
  expect(previewResolvedEndpointUrl('anthropic', 'https://proxy.example.com/v1/')).toBe(
    'https://proxy.example.com/v1/messages'
  );
  expect(previewResolvedEndpointUrl('anthropic', 'not-a-url')).toBeNull();
});

test('ModelSettingsModal 仅展示自定义服务（OpenAI / Anthropic 协议）并支持切换保存', async () => {
  const savedConfigs: ModelConfig[] = [];
  let currentConfig: ModelConfig = {
    provider: 'custom-openai',
    model: '',
    whisperModel: 'large-v3',
    customProtocol: 'openai',
    customOpenAIEndpoint: '',
    customOpenAIModel: '',
    customOpenAIApiKey: '',
  };

  let renderer: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <ModelSettingsModal
        modelConfig={currentConfig}
        setModelConfig={(next) => {
          currentConfig = typeof next === 'function' ? next(currentConfig) : next;
        }}
        onSave={(cfg) => {
          savedConfigs.push(cfg);
        }}
        skipInitialFetch={true}
      />
    );
  });

  const initialText = collectText(renderer!.root);
  expect(initialText).toContain('OpenAI 协议');
  expect(initialText).toContain('Anthropic 协议');
  expect(initialText).not.toContain('Ollama');
  expect(initialText).not.toContain('OpenRouter');
  expect(initialText).not.toContain('Groq');
  expect(initialText).not.toContain('内置 AI');

  // Switch to Anthropic protocol
  const anthropicBtn = renderer!.root
    .findAllByType('button')
    .find((btn) => collectText(btn).includes('Anthropic 协议'));
  expect(anthropicBtn).toBeDefined();
  await act(async () => {
    anthropicBtn!.props.onClick();
  });

  // Fill endpoint, model, and API key
  const endpointInput = renderer!.root.findByProps({ id: 'custom-endpoint' });
  const modelInput = renderer!.root.findByProps({ id: 'custom-model' });
  const keyInput = renderer!.root.findByProps({ id: 'custom-api-key' });

  await act(async () => {
    endpointInput.props.onChange({ target: { value: 'https://claude-proxy.example.com' } });
    modelInput.props.onChange({ target: { value: 'claude-sonnet-4-5-20250929' } });
    keyInput.props.onChange({ target: { value: 'sk-ant-demo' } });
  });

  // Preview resolved endpoint URL
  expect(collectText(renderer!.root)).toContain(
    'https://claude-proxy.example.com/v1/messages'
  );

  // Test connection with Anthropic protocol
  const testBtn = renderer!.root
    .findAllByType('button')
    .find((btn) => collectText(btn).includes('测试连接'));
  expect(testBtn).toBeDefined();
  await act(async () => {
    await testBtn!.props.onClick();
  });

  const testCall = invokeMock.mock.calls.find(
    ([cmd]) => cmd === 'api_test_custom_openai_connection'
  );
  expect(testCall).toBeDefined();
  expect(testCall?.[1]).toEqual({
    protocol: 'anthropic',
    endpoint: 'https://claude-proxy.example.com',
    apiKey: 'sk-ant-demo',
    model: 'claude-sonnet-4-5-20250929',
  });

  // Save configuration
  const saveBtn = renderer!.root
    .findAllByType('button')
    .find((btn) => collectText(btn).includes('保存配置'));
  expect(saveBtn).toBeDefined();
  await act(async () => {
    await saveBtn!.props.onClick();
  });

  const saveCall = invokeMock.mock.calls.find(
    ([cmd]) => cmd === 'api_save_custom_openai_config'
  );
  expect(saveCall).toBeDefined();
  expect(saveCall?.[1]).toMatchObject({
    protocol: 'anthropic',
    endpoint: 'https://claude-proxy.example.com',
    apiKey: 'sk-ant-demo',
    model: 'claude-sonnet-4-5-20250929',
  });

  expect(savedConfigs).toHaveLength(1);
  expect(savedConfigs[0].provider).toBe('custom-anthropic');
  expect(savedConfigs[0].customProtocol).toBe('anthropic');
  expect(savedConfigs[0].model).toBe('claude-sonnet-4-5-20250929');

  await act(async () => renderer!.unmount());
});

test('ModelSettingsModal 支持拉取候选模型、点击设为默认并保存 models 列表', async () => {
  const origImpl = invokeMock.getMockImplementation();
  invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'api_list_custom_models') {
      return ['model-a', 'model-b', 'model-c', 'model-d'];
    }
    return origImpl ? origImpl(cmd, args) : null;
  });

  try {
    const savedConfigs: ModelConfig[] = [];
    const baseConfig: ModelConfig = {
      provider: 'custom-openai',
      model: 'model-a',
      whisperModel: 'large-v3',
      customProtocol: 'openai',
      customOpenAIEndpoint: 'https://relay.example.com/v1',
      customOpenAIModel: 'model-a',
      customOpenAIApiKey: 'sk-test',
      availableModels: ['model-a', 'model-b'],
    };

    let renderer: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ModelSettingsModal
          modelConfig={baseConfig}
          setModelConfig={() => {}}
          onSave={(cfg) => {
            savedConfigs.push(cfg);
          }}
          skipInitialFetch={true}
        />
      );
    });

    const fetchBtn = renderer!.root
      .findAllByType('button')
      .find((btn) => collectText(btn).includes('拉取供应商模型'));
    expect(fetchBtn).toBeDefined();
    await act(async () => {
      await fetchBtn!.props.onClick();
    });

    const listCall = invokeMock.mock.calls.find(([cmd]) => cmd === 'api_list_custom_models');
    expect(listCall?.[1]).toEqual({
      protocol: 'openai',
      endpoint: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
    });
    expect(collectText(renderer!.root)).toContain('model-d');

    // Click chip to make model-c the default model
    const modelCChipBtn = renderer!.root
      .findAllByType('button')
      .find((btn) => btn.props.title === '点击设为默认：model-c');
    expect(modelCChipBtn).toBeDefined();
    await act(async () => {
      modelCChipBtn!.props.onClick();
    });

    const saveBtn = renderer!.root
      .findAllByType('button')
      .find((btn) => collectText(btn).includes('保存配置'));
    await act(async () => {
      await saveBtn!.props.onClick();
    });

    const saveCall = invokeMock.mock.calls.findLast(
      ([cmd]) => cmd === 'api_save_custom_openai_config'
    );
    expect(saveCall?.[1]?.model).toBe('model-c');
    expect(saveCall?.[1]?.models).toEqual(
      expect.arrayContaining(['model-a', 'model-b', 'model-c', 'model-d'])
    );
    expect((saveCall?.[1]?.models as string[]).length).toBe(4);
    expect(savedConfigs[0].model).toBe('model-c');

    await act(async () => renderer!.unmount());
  } finally {
    if (origImpl) invokeMock.mockImplementation(origImpl);
  }
});
