import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { env } from '../../config/env';
import { HttpError } from '../../utils/application-error';
import { getTraceHeaders } from '../../utils/tracing';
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

export function isPrivateIp(address: string): boolean {
  const ip = address.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]!;
  const family = isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) {
    const hextets = parseIpv6(ip);
    return hextets === null ? true : isPrivateIpv6(hextets);
  }
  return true;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && (c === 0 || c === 2))
    || (a === 192 && b === 88 && c === 99)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224;
}

function parseIpv6(input: string): number[] | null {
  let ip = input;
  const lastColon = ip.lastIndexOf(':');
  const tail = ip.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (isIP(tail) !== 4) return null;
    const octets = tail.split('.').map(Number);
    const high = ((octets[0]! << 8) | octets[1]!).toString(16);
    const low = ((octets[2]! << 8) | octets[3]!).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const doubleColon = ip.indexOf('::');
  if (doubleColon !== ip.lastIndexOf('::')) return null;
  let groups: string[];
  if (doubleColon >= 0) {
    const left = ip.slice(0, doubleColon);
    const right = ip.slice(doubleColon + 2);
    const leftParts = left ? left.split(':') : [];
    const rightParts = right ? right.split(':') : [];
    const missing = 8 - leftParts.length - rightParts.length;
    if (missing < 1) return null;
    groups = [...leftParts, ...Array<string>(missing).fill('0'), ...rightParts];
  } else {
    groups = ip.split(':');
  }
  if (groups.length !== 8) return null;
  const hextets = groups.map((group) => (
    /^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : Number.NaN
  ));
  return hextets.some(Number.isNaN) ? null : hextets;
}

function isPrivateIpv6(hextets: number[]): boolean {
  const [a, b, c, d, e, f, g, h] = hextets as [number, number, number, number, number, number, number, number];
  if (hextets.every((part) => part === 0)) return true;
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0 && g === 0 && h === 1) return true;
  // IPv4-mapped ::ffff:0:0/96
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) {
    return isPrivateIpv4(`${g >> 8}.${g & 0xff}.${h >> 8}.${h & 0xff}`);
  }
  // IPv4-compatible ::/96 (excluding :: and ::1 above)
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0) return true;
  // NAT64 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (a === 0x0064 && b === 0xff9b) {
    if (c === 0 && d === 0 && e === 0 && f === 0) {
      return isPrivateIpv4(`${g >> 8}.${g & 0xff}.${h >> 8}.${h & 0xff}`);
    }
    return true;
  }
  // 6to4 2002::/16 embeds an IPv4 address in hextets 1-2.
  if (a === 0x2002) {
    return isPrivateIpv4(`${b >> 8}.${b & 0xff}.${c >> 8}.${c & 0xff}`);
  }
  if ((a & 0xffc0) === 0xfec0) return true; // site-local fec0::/10
  if ((a & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((a & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((a & 0xff00) === 0xff00) return true; // multicast
  if (a === 0x2001 && b === 0x0db8) return true; // documentation
  return false;
}

function isProduction(): boolean {
  return process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production';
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
    // Called immediately before fetch, but DNS is re-resolved by fetch itself:
    // a pinned dispatcher would be needed to fully close the rebinding window.
    const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true }).catch(() => {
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
    response = await fetch(endpoint, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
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
