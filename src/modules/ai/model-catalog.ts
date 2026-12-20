export const AI_PROVIDER_IDS = ['gemini', 'xai', 'deepseek', 'opencode', 'custom'] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const AI_REPORT_PROVIDERS = ['google-genai', 'xai', 'deepseek', 'opencode', 'custom', 'deterministic'] as const;
export type AiReportProvider = (typeof AI_REPORT_PROVIDERS)[number];

export const AI_MODEL_TIERS = ['free', 'paid'] as const;
export type AiModelTier = (typeof AI_MODEL_TIERS)[number];

export const AI_MODEL_CAPABILITIES = ['fast', 'reasoning', 'coding'] as const;
export type AiModelCapability = (typeof AI_MODEL_CAPABILITIES)[number];

export interface AiCatalogModel {
  id: string;
  label: string;
  tier: AiModelTier;
  capabilities: AiModelCapability[];
}

export interface CustomAiModel {
  id: string;
  label?: string;
  tier?: AiModelTier;
  capabilities?: AiModelCapability[];
}

export interface AiCatalogProvider {
  id: AiProviderId;
  label: string;
  kind: 'gemini' | 'openai-compatible';
  baseUrl: string | null;
  models: AiCatalogModel[];
}

export const AI_CATALOG: {
  capabilities: readonly AiModelCapability[];
  tiers: readonly AiModelTier[];
  providers: AiCatalogProvider[];
} = {
  capabilities: AI_MODEL_CAPABILITIES,
  tiers: AI_MODEL_TIERS,
  providers: [
    {
      id: 'gemini',
      label: 'Google Gemini',
      kind: 'gemini',
      baseUrl: null,
      models: [
        { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', tier: 'free', capabilities: ['fast'] },
        { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', tier: 'free', capabilities: ['fast'] },
        { id: 'gemini-flash-lite-latest', label: 'Gemini Flash-Lite Latest', tier: 'free', capabilities: ['fast'] },
        { id: 'gemini-flash-latest', label: 'Gemini Flash Latest', tier: 'free', capabilities: ['fast', 'coding'] },
        { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview', tier: 'free', capabilities: ['fast', 'coding'] },
        { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', tier: 'paid', capabilities: ['reasoning', 'coding'] },
      ],
    },
    {
      id: 'xai',
      label: 'xAI Grok',
      kind: 'openai-compatible',
      baseUrl: 'https://api.x.ai/v1',
      models: [
        { id: 'grok-4', label: 'Grok 4', tier: 'paid', capabilities: ['reasoning', 'coding'] },
        { id: 'grok-4-fast', label: 'Grok 4 Fast', tier: 'paid', capabilities: ['fast', 'coding'] },
        { id: 'grok-code-fast-1', label: 'Grok Code Fast 1', tier: 'paid', capabilities: ['fast', 'coding'] },
      ],
    },
    {
      id: 'deepseek',
      label: 'DeepSeek',
      kind: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      models: [
        { id: 'deepseek-chat', label: 'DeepSeek Chat', tier: 'paid', capabilities: ['fast', 'coding'] },
        { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner', tier: 'paid', capabilities: ['reasoning', 'coding'] },
      ],
    },
    {
      id: 'opencode',
      label: 'OpenCode Zen',
      kind: 'openai-compatible',
      baseUrl: 'https://opencode.ai/zen/v1',
      models: [
        { id: 'big-pickle', label: 'Big Pickle', tier: 'free', capabilities: ['reasoning', 'coding'] },
        { id: 'grok-code', label: 'Grok Code', tier: 'free', capabilities: ['fast', 'coding'] },
        { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', tier: 'paid', capabilities: ['reasoning', 'coding'] },
        { id: 'gpt-5', label: 'GPT-5', tier: 'paid', capabilities: ['reasoning', 'coding'] },
        { id: 'kimi-k2', label: 'Kimi K2', tier: 'paid', capabilities: ['reasoning', 'coding'] },
        { id: 'qwen3-coder', label: 'Qwen3 Coder', tier: 'paid', capabilities: ['fast', 'coding'] },
      ],
    },
    {
      id: 'custom',
      label: 'Custom (OpenAI-compatible)',
      kind: 'openai-compatible',
      baseUrl: null,
      models: [],
    },
  ],
};

export function findCatalogProvider(providerId: AiProviderId): AiCatalogProvider {
  const provider = AI_CATALOG.providers.find((entry) => entry.id === providerId);
  if (!provider) throw new Error(`Unknown AI provider: ${providerId}`);
  return provider;
}

export function findCatalogModel(providerId: AiProviderId, modelId: string): AiCatalogModel | undefined {
  return findCatalogProvider(providerId).models.find((model) => model.id === modelId);
}

export function providerReportName(providerId: AiProviderId): AiReportProvider {
  return providerId === 'gemini' ? 'google-genai' : providerId;
}

export function presetBaseUrl(providerId: AiProviderId): string | null {
  return findCatalogProvider(providerId).baseUrl;
}
