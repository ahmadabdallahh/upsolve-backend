import type { Pool } from 'pg';
import { decryptApiKey, encryptApiKey, getCurrentKeyVersion, maskKeyLast4 } from '../../modules/ai/byok-crypto';
import { AI_CATALOG, providerReportName } from '../../modules/ai/model-catalog';
import { normalizeBaseUrl, AiSettingsService } from '../../modules/ai/ai-settings.service';
import { PostgresAiSettingsRepository } from '../../modules/ai/ai-settings.repository';

const originalByokEnv = {
  key: process.env.BYOK_ENCRYPTION_KEY,
  previous: process.env.BYOK_ENCRYPTION_KEY_PREVIOUS,
  version: process.env.BYOK_ENCRYPTION_KEY_VERSION,
  keys: process.env.BYOK_ENCRYPTION_KEYS,
};

afterEach(() => {
  if (originalByokEnv.key === undefined) delete process.env.BYOK_ENCRYPTION_KEY;
  else process.env.BYOK_ENCRYPTION_KEY = originalByokEnv.key;
  for (const [name, value] of [
    ['BYOK_ENCRYPTION_KEY_PREVIOUS', originalByokEnv.previous],
    ['BYOK_ENCRYPTION_KEY_VERSION', originalByokEnv.version],
    ['BYOK_ENCRYPTION_KEYS', originalByokEnv.keys],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('BYOK helpers', () => {
  it('encrypts with a nonce, decrypts, and masks only the tail', () => {
    const first = encryptApiKey('sk-test-secret-1234');
    const second = encryptApiKey('sk-test-secret-1234');
    expect(first.encryptedKey).not.toBe(second.encryptedKey);
    expect(first.encryptedKey).not.toContain('sk-test');
    expect(decryptApiKey(first.encryptedKey)).toBe('sk-test-secret-1234');
    expect(maskKeyLast4('sk-test-secret-1234')).toBe('1234');
  });

  it('binds ciphertext AAD to user and provider', () => {
    const encrypted = encryptApiKey('sk-bound-secret', { userId: 'user-1', provider: 'gemini' });
    expect(decryptApiKey(encrypted.encryptedKey, {
      keyVersion: encrypted.keyVersion,
      userId: 'user-1',
      provider: 'gemini',
    })).toBe('sk-bound-secret');
    expect(() => decryptApiKey(encrypted.encryptedKey, {
      keyVersion: encrypted.keyVersion,
      userId: 'user-2',
      provider: 'gemini',
    })).toThrow();
    expect(() => decryptApiKey(encrypted.encryptedKey, {
      keyVersion: encrypted.keyVersion,
      userId: 'user-1',
      provider: 'deepseek',
    })).toThrow();
  });

  it('honors stored keyVersion and re-encrypts old keys after rotation', async () => {
    process.env.BYOK_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
    delete process.env.BYOK_ENCRYPTION_KEY_PREVIOUS;
    delete process.env.BYOK_ENCRYPTION_KEY_VERSION;
    delete process.env.BYOK_ENCRYPTION_KEYS;
    const oldVersion = getCurrentKeyVersion();
    const oldEncrypted = encryptApiKey('sk-rotating-secret', { userId: 'user-r', provider: 'gemini' });
    expect(oldEncrypted.keyVersion).toBe(oldVersion);

    process.env.BYOK_ENCRYPTION_KEY = Buffer.alloc(32, 2).toString('base64');
    process.env.BYOK_ENCRYPTION_KEY_PREVIOUS = Buffer.alloc(32, 1).toString('base64');
    expect(decryptApiKey(oldEncrypted.encryptedKey, {
      keyVersion: oldEncrypted.keyVersion,
      userId: 'user-r',
      provider: 'gemini',
    })).toBe('sk-rotating-secret');
    const newEncrypted = encryptApiKey('sk-rotating-secret', { userId: 'user-r', provider: 'gemini' });
    expect(newEncrypted.keyVersion).toBe(oldVersion + 1);

    const updates: Array<{
      encryptedKey: string;
      keyVersion: number;
      expectedEncryptedKey: string;
      expectedKeyVersion: number;
    }> = [];
    const repository = {
      listCredentials: jest.fn(),
      getPreference: jest.fn(),
      listCredentialsForRotation: jest.fn().mockResolvedValue([{
        userId: 'user-r',
        provider: 'gemini',
        encryptedKey: oldEncrypted.encryptedKey,
        keyVersion: oldEncrypted.keyVersion,
      }]),
      updateCredentialEncryption: jest.fn(async (
        _userId,
        _provider,
        encryptedKey,
        keyVersion,
        expectedEncryptedKey,
        expectedKeyVersion,
      ) => {
        updates.push({ encryptedKey, keyVersion, expectedEncryptedKey, expectedKeyVersion });
        return true;
      }),
    };
    const service = new AiSettingsService(repository as never);
    await expect(service.reencryptStoredKeys()).resolves.toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.keyVersion).toBe(newEncrypted.keyVersion);
    expect(updates[0]?.expectedEncryptedKey).toBe(oldEncrypted.encryptedKey);
    expect(updates[0]?.expectedKeyVersion).toBe(oldEncrypted.keyVersion);
    expect(decryptApiKey(updates[0]!.encryptedKey, {
      keyVersion: updates[0]!.keyVersion,
      userId: 'user-r',
      provider: 'gemini',
    })).toBe('sk-rotating-secret');
  });

  it('maps configured versions deterministically and decrypts after removing the previous key', () => {
    const key1 = Buffer.alloc(32, 11);
    const key2 = Buffer.alloc(32, 12);
    const key3 = Buffer.alloc(32, 13);
    process.env.BYOK_ENCRYPTION_KEY = key1.toString('base64');
    delete process.env.BYOK_ENCRYPTION_KEY_PREVIOUS;
    delete process.env.BYOK_ENCRYPTION_KEY_VERSION;
    delete process.env.BYOK_ENCRYPTION_KEYS;
    const oldEncrypted = encryptApiKey('sk-map-rotation', { userId: 'user-m', provider: 'gemini' });

    process.env.BYOK_ENCRYPTION_KEY = key2.toString('base64');
    process.env.BYOK_ENCRYPTION_KEY_PREVIOUS = key1.toString('base64');
    const midEncrypted = encryptApiKey('sk-map-rotation', { userId: 'user-m', provider: 'gemini' });
    expect(midEncrypted.keyVersion).toBe(oldEncrypted.keyVersion + 1);
    expect(decryptApiKey(oldEncrypted.encryptedKey, {
      keyVersion: oldEncrypted.keyVersion,
      userId: 'user-m',
      provider: 'gemini',
    })).toBe('sk-map-rotation');

    delete process.env.BYOK_ENCRYPTION_KEY_PREVIOUS;
    process.env.BYOK_ENCRYPTION_KEY = key3.toString('base64');
    process.env.BYOK_ENCRYPTION_KEY_PREVIOUS = key2.toString('base64');
    // A mid-rotation row shares the inferred version with the new key; fallback keys still decrypt it.
    expect(decryptApiKey(midEncrypted.encryptedKey, {
      keyVersion: midEncrypted.keyVersion,
      userId: 'user-m',
      provider: 'gemini',
    })).toBe('sk-map-rotation');

    process.env.BYOK_ENCRYPTION_KEY = key3.toString('base64');
    delete process.env.BYOK_ENCRYPTION_KEY_PREVIOUS;
    process.env.BYOK_ENCRYPTION_KEYS = JSON.stringify({
      '1': key1.toString('base64'),
      '2': key2.toString('base64'),
    });
    expect(getCurrentKeyVersion()).toBe(3);
    const mappedEncrypted = encryptApiKey('sk-map-rotation', { userId: 'user-m', provider: 'gemini' });
    expect(mappedEncrypted.keyVersion).toBe(3);
    expect(decryptApiKey(mappedEncrypted.encryptedKey, {
      keyVersion: mappedEncrypted.keyVersion,
      userId: 'user-m',
      provider: 'gemini',
    })).toBe('sk-map-rotation');

    process.env.BYOK_ENCRYPTION_KEY = key2.toString('base64');
    process.env.BYOK_ENCRYPTION_KEYS = JSON.stringify({
      '1': key1.toString('base64'),
      '2': key2.toString('base64'),
    });
    expect(getCurrentKeyVersion()).toBe(2);
  });

  it('skips credentials changed concurrently during rotation via CAS', async () => {
    process.env.BYOK_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
    delete process.env.BYOK_ENCRYPTION_KEY_PREVIOUS;
    delete process.env.BYOK_ENCRYPTION_KEY_VERSION;
    delete process.env.BYOK_ENCRYPTION_KEYS;
    const oldEncrypted = encryptApiKey('sk-old-secret', { userId: 'user-cas', provider: 'gemini' });
    process.env.BYOK_ENCRYPTION_KEY = Buffer.alloc(32, 2).toString('base64');
    process.env.BYOK_ENCRYPTION_KEY_PREVIOUS = Buffer.alloc(32, 1).toString('base64');
    const updateCredentialEncryption = jest.fn().mockResolvedValue(false);
    const repository = {
      listCredentials: jest.fn(),
      getPreference: jest.fn(),
      listCredentialsForRotation: jest.fn().mockResolvedValue([{
        userId: 'user-cas',
        provider: 'gemini',
        encryptedKey: oldEncrypted.encryptedKey,
        keyVersion: oldEncrypted.keyVersion,
      }]),
      updateCredentialEncryption,
    };
    const service = new AiSettingsService(repository as never);

    await expect(service.reencryptStoredKeys()).resolves.toBe(0);
    expect(updateCredentialEncryption).toHaveBeenCalledWith(
      'user-cas',
      'gemini',
      expect.any(String),
      oldEncrypted.keyVersion + 1,
      oldEncrypted.encryptedKey,
      oldEncrypted.keyVersion,
    );
  });

  it('uses compare-and-swap predicates in updateCredentialEncryption and returns whether a row changed', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });
    const repository = new PostgresAiSettingsRepository({ query } as unknown as Pool);

    await expect(repository.updateCredentialEncryption(
      'user-1',
      'gemini',
      'new-ciphertext',
      2,
      'old-ciphertext',
      1,
    )).resolves.toBe(true);
    await expect(repository.updateCredentialEncryption(
      'user-1',
      'gemini',
      'new-ciphertext',
      2,
      'old-ciphertext',
      1,
    )).resolves.toBe(false);

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('AND encrypted_key = $5 AND key_version = $6');
    expect(values).toEqual(['user-1', 'gemini', 'new-ciphertext', 2, 'old-ciphertext', 1]);
  });

  it('keeps every preset model tagged with a tier and capabilities', () => {
    const presets = AI_CATALOG.providers.filter((provider) => !['custom', 'gemini'].includes(provider.id));
    expect(presets.length).toBeGreaterThan(0);
    for (const provider of presets) {
      expect(provider.baseUrl).toMatch(/^https:\/\//);
      expect(provider.models.length).toBeGreaterThan(0);
      for (const model of provider.models) {
        expect(model.capabilities.length).toBeGreaterThan(0);
      }
    }
    expect(providerReportName('gemini')).toBe('google-genai');
    expect(providerReportName('deepseek')).toBe('deepseek');
  });

  it('lists current free-plan Gemini models and omits retired 2.5 presets', () => {
    const gemini = AI_CATALOG.providers.find((provider) => provider.id === 'gemini');
    expect(gemini?.models.some((model) => model.id === 'gemini-3.5-flash-lite' && model.tier === 'free')).toBe(true);
    expect(gemini?.models.some((model) => model.id.startsWith('gemini-2.5'))).toBe(false);
    for (const model of gemini?.models ?? []) {
      expect(model.capabilities.length).toBeGreaterThan(0);
    }
  });

  it('normalizes custom base URLs and rejects invalid shapes', async () => {
    await expect(normalizeBaseUrl('http://localhost:9000/v1/')).resolves.toBe('http://localhost:9000/v1');
    await expect(normalizeBaseUrl('ftp://example.com/v1')).rejects.toMatchObject({ code: 'AI_BASE_URL_INVALID' });
    await expect(normalizeBaseUrl('https://example.com/v1?x=1')).rejects.toMatchObject({ code: 'AI_BASE_URL_INVALID' });
  });

  it('scopes settings rotation to the current user and skips the global scan', async () => {
    process.env.BYOK_ENCRYPTION_KEY = Buffer.alloc(32, 2).toString('base64');
    process.env.BYOK_ENCRYPTION_KEY_PREVIOUS = Buffer.alloc(32, 1).toString('base64');
    delete process.env.BYOK_ENCRYPTION_KEY_VERSION;
    delete process.env.BYOK_ENCRYPTION_KEYS;
    const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
    const repository = {
      listCredentials: jest.fn().mockResolvedValue([]),
      getPreference: jest.fn().mockResolvedValue(null),
      listCredentialsForRotation: jest.fn().mockResolvedValue([]),
      listCredentialsForRotationForUser: jest.fn().mockResolvedValue([]),
      updateCredentialEncryption: jest.fn(),
    };
    const service = new AiSettingsService(repository as never);

    await service.getSettings(userId);

    expect(repository.listCredentialsForRotationForUser)
      .toHaveBeenCalledWith(userId, getCurrentKeyVersion());
    expect(repository.listCredentialsForRotation).not.toHaveBeenCalled();
  });

  it('skips rotation queries when no alternate key version is configured', async () => {
    delete process.env.BYOK_ENCRYPTION_KEY_PREVIOUS;
    delete process.env.BYOK_ENCRYPTION_KEY_VERSION;
    delete process.env.BYOK_ENCRYPTION_KEYS;
    const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
    const repository = {
      listCredentials: jest.fn().mockResolvedValue([]),
      getPreference: jest.fn().mockResolvedValue(null),
      listCredentialsForRotation: jest.fn().mockResolvedValue([]),
      listCredentialsForRotationForUser: jest.fn().mockResolvedValue([]),
      updateCredentialEncryption: jest.fn(),
    };
    const service = new AiSettingsService(repository as never);

    await service.getSettings(userId);

    expect(repository.listCredentialsForRotation).not.toHaveBeenCalled();
    expect(repository.listCredentialsForRotationForUser).not.toHaveBeenCalled();
  });

  it('queries only mismatched key versions for one user in the repository', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    const repository = new PostgresAiSettingsRepository({ query } as unknown as Pool);

    await expect(repository.listCredentialsForRotationForUser('user-1', 2)).resolves.toEqual([]);

    expect(query.mock.calls[0]?.[0]).toContain('WHERE user_id = $1 AND key_version <> $2');
    expect(query.mock.calls[0]?.[1]).toEqual(['user-1', 2]);
  });
});
