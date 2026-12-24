/**
 * Configuration Service
 *
 * Handles all configuration-related Tauri backend calls.
 * Pure 1-to-1 wrapper - no error handling changes, exact same behavior as direct invoke calls.
 */

import { invoke } from '@tauri-apps/api/core';
import { TranscriptModelProps } from '@/components/TranscriptSettings';

export type CustomServiceProtocol = 'openai' | 'anthropic';

export interface ModelConfig {
  provider:
    | 'custom-openai'
    | 'custom-anthropic'
    | 'ollama'
    | 'groq'
    | 'claude'
    | 'openrouter'
    | 'openai'
    | 'builtin-ai';
  model: string;
  whisperModel: string;
  /**
   * @deprecated Use custom service configuration instead.
   */
  apiKey?: string | null;
  ollamaEndpoint?: string | null;
  // Custom service fields (OpenAI & Anthropic protocols)
  customProtocol?: CustomServiceProtocol | null;
  customOpenAIEndpoint?: string | null;
  customOpenAIModel?: string | null;
  customOpenAIApiKey?: string | null;
  maxTokens?: number | null;
  temperature?: number | null;
  topP?: number | null;
  /** Candidate model IDs saved for the current summary provider. */
  availableModels?: string[];
}

export interface CustomOpenAIConfig {
  protocol?: CustomServiceProtocol;
  endpoint: string;
  apiKey: string | null;
  model: string;
  models?: string[];
  maxTokens: number | null;
  temperature: number | null;
  topP: number | null;
}

export interface RecordingPreferences {
  device_selection_version: [number, number];
  preferred_mic_device: string | null;
  preferred_system_device: string | null;
}

export function isCustomSummaryProvider(provider: string | null | undefined): boolean {
  return provider === 'custom-openai' || provider === 'custom-anthropic';
}

export function resolveCustomProtocol(
  provider?: string | null,
  savedProtocol?: string | null
): CustomServiceProtocol {
  if (savedProtocol === 'anthropic' || provider === 'custom-anthropic') {
    return 'anthropic';
  }
  return 'openai';
}

export function protocolToProvider(
  protocol: CustomServiceProtocol
): 'custom-openai' | 'custom-anthropic' {
  return protocol === 'anthropic' ? 'custom-anthropic' : 'custom-openai';
}

export function formatSummaryProviderLabel(provider?: string | null): string {
  if (provider === 'custom-anthropic') return '自定义服务（Anthropic）';
  if (provider === 'custom-openai') return '自定义服务（OpenAI）';
  return provider || '自定义服务';
}

/**
 * Configuration Service
 * Singleton service for managing app configuration
 */
export class ConfigService {
  /**
   * Get saved transcript model configuration
   * @returns Promise with { provider, model, apiKey }
   */
  async getTranscriptConfig(): Promise<TranscriptModelProps> {
    return invoke<TranscriptModelProps>('api_get_transcript_config');
  }

  /**
   * Get saved summary model configuration
   * @returns Promise with { provider, model, whisperModel }
   */
  async getModelConfig(): Promise<ModelConfig> {
    return invoke<ModelConfig>('api_get_model_config');
  }

  /**
   * Get saved audio device preferences
   * @returns Promise with { preferred_mic_device, preferred_system_device }
   */
  async getRecordingPreferences(): Promise<RecordingPreferences> {
    return invoke<RecordingPreferences>('get_recording_preferences');
  }

  /**
   * Get custom LLM service configuration (OpenAI or Anthropic protocol)
   * @returns Promise with CustomOpenAIConfig or null if not configured
   */
  async getCustomOpenAIConfig(): Promise<CustomOpenAIConfig | null> {
    return invoke<CustomOpenAIConfig | null>('api_get_custom_openai_config');
  }

  /**
   * Save custom LLM service configuration (OpenAI or Anthropic protocol)
   * @param config - CustomOpenAIConfig to save
   * @returns Promise with result status
   */
  async saveCustomOpenAIConfig(
    config: CustomOpenAIConfig
  ): Promise<{ status: string; message: string }> {
    return invoke<{ status: string; message: string }>('api_save_custom_openai_config', {
      protocol: config.protocol ?? 'openai',
      endpoint: config.endpoint,
      apiKey: config.apiKey,
      model: config.model,
      models: config.models ?? null,
      maxTokens: config.maxTokens,
      temperature: config.temperature,
      topP: config.topP,
    });
  }

  async listCustomModels(
    endpoint: string,
    apiKey: string | null,
    protocol: CustomServiceProtocol = 'openai'
  ): Promise<string[]> {
    return invoke<string[]>('api_list_custom_models', {
      protocol,
      endpoint,
      apiKey,
    });
  }

  /**
   * Test custom LLM service connection (OpenAI or Anthropic protocol)
   * @param endpoint - API endpoint URL
   * @param apiKey - Optional API key
   * @param model - Model name
   * @param protocol - Protocol ('openai' | 'anthropic')
   * @returns Promise with test result
   */
  async testCustomOpenAIConnection(
    endpoint: string,
    apiKey: string | null,
    model: string,
    protocol: CustomServiceProtocol = 'openai'
  ): Promise<{ status: string; message: string; http_status?: number }> {
    return invoke<{ status: string; message: string; http_status?: number }>(
      'api_test_custom_openai_connection',
      {
        protocol,
        endpoint,
        apiKey,
        model,
      }
    );
  }
}

// Export singleton instance
export const configService = new ConfigService();
