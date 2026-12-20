import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../../config/env';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
// Why: v1 rows predate AAD binding and were encrypted without a key-version key ring.
export const CURRENT_KEY_VERSION = 2;

export interface ByokEncryptionContext {
  userId: string;
  provider: string;
}

export interface DecryptApiKeyOptions extends Partial<ByokEncryptionContext> {
  keyVersion?: number;
  context?: string;
}

function envValue(name: 'BYOK_ENCRYPTION_KEY' | 'BYOK_ENCRYPTION_KEY_PREVIOUS' | 'BYOK_ENCRYPTION_KEY_VERSION' | 'BYOK_ENCRYPTION_KEYS'): string | undefined {
  const raw = process.env[name];
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim();
  const configured = env[name];
  return typeof configured === 'string' && configured.trim() !== '' ? configured.trim() : undefined;
}

function decodeKey(value: string | undefined): Buffer {
  if (!value) throw new Error('BYOK_ENCRYPTION_KEY must decode to 32 bytes.');
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('BYOK_ENCRYPTION_KEY must decode to 32 bytes.');
  return key;
}

function previousKeyValue(): string | undefined {
  return envValue('BYOK_ENCRYPTION_KEY_PREVIOUS');
}

export function getCurrentKeyVersion(): number {
  const explicit = envValue('BYOK_ENCRYPTION_KEY_VERSION');
  if (explicit) {
    const parsed = Number(explicit);
    if (Number.isInteger(parsed) && parsed >= 1) return parsed;
  }
  const mapped = versionKeyMap();
  if (mapped.size > 0) {
    const currentRaw = envValue('BYOK_ENCRYPTION_KEY');
    if (currentRaw) {
      try {
        const current = decodeKey(currentRaw);
        const matchingVersions = [...mapped.entries()]
          .filter(([, value]) => {
            try {
              return decodeKey(value).equals(current);
            } catch {
              return false;
            }
          })
          .map(([version]) => version);
        if (matchingVersions.length > 0) return Math.max(...matchingVersions);
      } catch {
        // Invalid current key is surfaced by encrypt/decrypt; fall back to map ordering.
      }
    }
    return Math.max(...mapped.keys()) + 1;
  }
  return previousKeyValue() ? CURRENT_KEY_VERSION + 1 : CURRENT_KEY_VERSION;
}

function versionKeyMap(): Map<number, string> {
  const raw = envValue('BYOK_ENCRYPTION_KEYS');
  if (!raw) return new Map();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return new Map();
    const entries = new Map<number, string>();
    for (const [version, value] of Object.entries(parsed)) {
      const numericVersion = Number(version);
      if (Number.isInteger(numericVersion) && numericVersion >= 1 && typeof value === 'string') {
        entries.set(numericVersion, value);
      }
    }
    return entries;
  } catch {
    return new Map();
  }
}

export function hasKeyRotationConfigured(): boolean {
  return Boolean(previousKeyValue()) || versionKeyMap().size > 0;
}

function keyForVersion(version: number): Buffer {
  const mapped = versionKeyMap().get(version);
  if (mapped) return decodeKey(mapped);
  const currentVersion = getCurrentKeyVersion();
  const current = decodeKey(envValue('BYOK_ENCRYPTION_KEY'));
  if (version === currentVersion) return current;
  if (version === 1 || version < currentVersion) {
    const previous = previousKeyValue();
    if (previous) return decodeKey(previous);
  }
  return current;
}

function candidateKeysForVersion(version: number): Buffer[] {
  const keys: Buffer[] = [];
  const seen = new Set<string>();
  const add = (key: Buffer): void => {
    const id = key.toString('hex');
    if (!seen.has(id)) {
      seen.add(id);
      keys.push(key);
    }
  };
  try { add(keyForVersion(version)); } catch { /* fall through to configured keys */ }
  const current = envValue('BYOK_ENCRYPTION_KEY');
  if (current) {
    try { add(decodeKey(current)); } catch { /* ignore invalid current key */ }
  }
  const previous = previousKeyValue();
  if (previous) {
    try { add(decodeKey(previous)); } catch { /* ignore invalid previous key */ }
  }
  for (const mapped of versionKeyMap().values()) {
    try { add(decodeKey(mapped)); } catch { /* ignore invalid mapped key */ }
  }
  return keys;
}

function resolveEncryptContext(
  contextOrUserId?: ByokEncryptionContext | string,
  provider?: string,
): ByokEncryptionContext | undefined {
  if (typeof contextOrUserId === 'string') return { userId: contextOrUserId, provider: provider ?? '' };
  return contextOrUserId;
}

function aadFor(context: ByokEncryptionContext | undefined): Buffer {
  if (!context) return Buffer.alloc(0);
  return Buffer.from(`${context.userId}:${context.provider}`, 'utf8');
}

export function encryptApiKey(
  plaintext: string,
  contextOrUserId?: ByokEncryptionContext | string,
  provider?: string,
): { encryptedKey: string; keyVersion: number } {
  const context = resolveEncryptContext(contextOrUserId, provider);
  const keyVersion = getCurrentKeyVersion();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, keyForVersion(keyVersion), iv);
  const aad = aadFor(context);
  if (aad.length > 0) cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encryptedKey: [iv, tag, ciphertext].map((part) => part.toString('base64url')).join('.'),
    keyVersion,
  };
}

export function decryptApiKey(
  encryptedKey: string,
  optionsOrVersion?: number | DecryptApiKeyOptions,
  userIdOrAad?: string,
  provider?: string,
): string {
  let keyVersion: number;
  let aad: Buffer;

  if (typeof optionsOrVersion === 'number') {
    keyVersion = optionsOrVersion;
    if (provider !== undefined && typeof userIdOrAad === 'string') {
      aad = aadFor({ userId: userIdOrAad, provider });
    } else if (typeof userIdOrAad === 'string' && userIdOrAad.length > 0) {
      aad = Buffer.from(userIdOrAad, 'utf8');
    } else {
      aad = Buffer.alloc(0);
    }
  } else if (optionsOrVersion && typeof optionsOrVersion === 'object') {
    keyVersion = optionsOrVersion.keyVersion ?? getCurrentKeyVersion();
    if (optionsOrVersion.context !== undefined) {
      aad = Buffer.from(optionsOrVersion.context, 'utf8');
    } else if (optionsOrVersion.userId !== undefined) {
      aad = aadFor({
        userId: optionsOrVersion.userId,
        provider: optionsOrVersion.provider ?? '',
      });
    } else {
      aad = Buffer.alloc(0);
    }
  } else {
    keyVersion = getCurrentKeyVersion();
    aad = Buffer.alloc(0);
  }

  const [ivPart, tagPart, ciphertextPart] = encryptedKey.split('.');
  if (!ivPart || !tagPart || !ciphertextPart) throw new Error('Encrypted API key is malformed.');
  const iv = Buffer.from(ivPart, 'base64url');
  const tag = Buffer.from(tagPart, 'base64url');
  const ciphertext = Buffer.from(ciphertextPart, 'base64url');
  const keys = candidateKeysForVersion(keyVersion);
  let firstError: unknown;
  for (const key of keys) {
    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv);
      // Why: v1 rows were encrypted before AAD binding existed; v2+ binds ciphertext to user+provider.
      if (keyVersion >= 2 && aad.length > 0) decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch (error) {
      firstError ??= error;
    }
  }
  throw firstError ?? new Error('No BYOK encryption key is configured.');
}

export function maskKeyLast4(apiKey: string): string {
  return apiKey.slice(-4);
}
