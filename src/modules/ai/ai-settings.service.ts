import { env } from '../../config/env';
import { HttpError } from '../../utils/application-error';
import { getTraceHeaders } from '../../utils/tracing';
import {
  isPrivateIp,
  isProduction,
  resolveHostAddresses,
  safeFetch,
  SafeFetchValidationError,
} from '../../utils/safe-fetch';
import { maskKeyLast4, encryptApiKey, decryptApiKey } from './byok-crypto';
import type { SaveAiKeyInput } from './ai-settings.validation';
import type { AiPreference, MaskedAiCredential, PostgresAiSettingsRepository, UpsertAiCredentialInput } from './ai-settings.repository';
import {
  AI_CATALOG,
  findCatalogModel,
  presetBaseUrl,
  providerReportName,
  type AiProviderId,
  type AiReportProvider,
  type CustomAiModel,
} from './model-catalog';

export { isPrivateIp };

export interface AiRunSelection {
  provider: AiProviderId;
  model: string;
}

export interface ResolvedAiRun {
  provider: AiProviderId;
  reportProvider: AiReportProvider;
  model: string;
  apiKey: string;
  baseUrl: string | null;
  usesServerKey: boolean;
}

export interface AiSettingsResponse {
  catalog: typeof AI_CATALOG;
  credentials: MaskedAiCredential[];
  preference: AiPreference | null;
}

function invalidBaseUrl(message = 'The custom base URL must be an http(s) URL without query or hash.'): HttpError {
  return new HttpError(422, 'AI_BASE_URL_INVALID', message);
}

export async function normalizeBaseUrl(input: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw invalidBaseUrl('The custom base URL must be a valid URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw invalidBaseUrl();
  }
  if (isProduction()) {
    if (url.protocol !== 'https:') throw invalidBaseUrl('Production custom base URL must use HTTPS.');
    const addresses = await resolveHostAddresses(url.hostname).catch(() => {
      throw invalidBaseUrl('The custom base URL host could not be resolved.');
    });
    if (addresses.length === 0 || addresses.some((entry) => isPrivateIp(entry.address))) {
      throw invalidBaseUrl('The custom base URL must resolve to a public address.');
    }
  }
  return url.href.replace(/\/+$/, '');
}

async function validateProviderKey(provider: AiProviderId, apiKey: string, baseUrl?: string): Promise<void> {
  const endpoint = provider === 'gemini'
    ? `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
    : `${presetBaseUrl(provider) ?? baseUrl ?? ''}/models`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(provider === 'gemini' ? {} : { Authorization: `Bearer ${apiKey}` }),
    ...getTraceHeaders(),
  };

  let response: Response;
  try {
    response = await safeFetch(endpoint, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    if (error instanceof SafeFetchValidationError) {
      throw invalidBaseUrl('The custom base URL must resolve to a public address.');
    }
    throw new HttpError(502, 'AI_PROVIDER_UNAVAILABLE', 'Could not reach the AI provider to validate the key.');
  }
  await cancelResponseBody(response);
  if (response.status >= 200 && response.status < 300) return;
  if ([400, 401, 403, 404].includes(response.status)) {
    throw new HttpError(422, 'AI_KEY_INVALID', provider === 'gemini'
      ? 'The Gemini API key was rejected.'
      : 'The API key or model-list endpoint was rejected by the provider.');
  }
  if (response.status >= 300 && response.status < 400) {
    throw new HttpError(422, 'AI_KEY_INVALID', 'The AI provider returned an unexpected redirect.');
  }
  throw new HttpError(502, 'AI_PROVIDER_UNAVAILABLE', 'The AI provider could not validate the key.');
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Body cancellation is best-effort cleanup.
  }
}

function dedupeCustomModels(models: CustomAiModel[]): CustomAiModel[] {
  const byId = new Map<string, CustomAiModel>();
  for (const model of models) {
    const id = model.id.trim();
    if (!id) continue;
    byId.set(id, { ...model, id });
  }
  return [...byId.values()];
}

function assertModelAllowed(provider: AiProviderId, model: string, customModels: CustomAiModel[]): void {
  const allowed = provider === 'custom'
    ? customModels.some((entry) => entry.id === model)
    : Boolean(findCatalogModel(provider, model));
  if (!allowed) {
    throw new HttpError(422, 'AI_MODEL_INVALID', 'That model is not available for the selected provider.');
  }
}

export class AiSettingsService {
  constructor(private readonly repository: PostgresAiSettingsRepository) {}

  async getSettings(userId: string): Promise<AiSettingsResponse> {
    const [credentials, preference] = await Promise.all([
      this.repository.listCredentials(userId),
      this.repository.getPreference(userId),
    ]);
    return { catalog: AI_CATALOG, credentials, preference };
  }

  async saveKey(userId: string, provider: AiProviderId, input: SaveAiKeyInput): Promise<MaskedAiCredential> {
    const apiKey = input.apiKey.trim();
    let baseUrl: string | null = null;
    let customName: string | null = null;
    let customModels: CustomAiModel[] = [];
    if (provider === 'custom') {
      if (!input.baseUrl) {
        throw new HttpError(422, 'AI_BASE_URL_REQUIRED', 'A base URL is required for a custom provider.');
      }
      baseUrl = await normalizeBaseUrl(input.baseUrl);
      customName = input.customName?.trim() || 'Custom provider';
      customModels = dedupeCustomModels(input.customModels ?? []);
    }
    await validateProviderKey(provider, apiKey, baseUrl ?? undefined);
    const { encryptedKey, keyVersion } = encryptApiKey(apiKey);
    const payload: UpsertAiCredentialInput = {
      provider,
      encryptedKey,
      keyVersion,
      keyLast4: maskKeyLast4(apiKey),
      baseUrl,
      customName,
      customModels,
    };
    return this.repository.upsertCredential(userId, payload);
  }

  async deleteKey(userId: string, provider: AiProviderId): Promise<{ provider: AiProviderId }> {
    await this.repository.deleteCredential(userId, provider);
    return { provider };
  }

  async setPreference(userId: string, provider: AiProviderId, model: string): Promise<AiPreference> {
    const credential = await this.repository.findCredential(userId, provider);
    if (!credential) {
      throw new HttpError(422, 'AI_PROVIDER_NOT_CONFIGURED', 'Save an API key for that provider first.');
    }
    assertModelAllowed(provider, model, credential.customModels);
    await this.repository.setPreference(userId, provider, model);
    return { provider, model };
  }

  serverGeminiRun(): ResolvedAiRun {
    return {
      provider: 'gemini',
      reportProvider: providerReportName('gemini'),
      model: env.GOOGLE_GENAI_MODEL,
      apiKey: env.GOOGLE_GENAI_API_KEY,
      baseUrl: null,
      usesServerKey: true,
    };
  }

  async resolveRun(userId: string, selection?: AiRunSelection): Promise<ResolvedAiRun> {
    if (selection) {
      const credential = await this.repository.findCredential(userId, selection.provider);
      if (!credential) {
        throw new HttpError(422, 'AI_PROVIDER_NOT_CONFIGURED', 'Save an API key for the selected provider first.');
      }
      assertModelAllowed(selection.provider, selection.model, credential.customModels);
      return this.toUserRun(selection.provider, selection.model, credential);
    }

    const preference = await this.repository.getPreference(userId);
    if (preference) {
      const credential = await this.repository.findCredential(userId, preference.provider);
      if (credential) {
        try {
          assertModelAllowed(preference.provider, preference.model, credential.customModels);
          return this.toUserRun(preference.provider, preference.model, credential);
        } catch {
          // Preference is stale; fall through to the server key.
        }
      }
    }
    return this.serverGeminiRun();
  }

  private toUserRun(
    provider: AiProviderId,
    model: string,
    credential: { encryptedKey: string; baseUrl: string | null },
  ): ResolvedAiRun {
    return {
      provider,
      reportProvider: providerReportName(provider),
      model,
      apiKey: decryptApiKey(credential.encryptedKey),
      baseUrl: provider === 'custom' ? credential.baseUrl : presetBaseUrl(provider),
      usesServerKey: false,
    };
  }
}
