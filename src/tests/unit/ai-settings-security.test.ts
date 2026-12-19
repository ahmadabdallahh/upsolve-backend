import { AiSettingsService } from '../../modules/ai/ai-settings.service';
import { decryptApiKey } from '../../modules/ai/byok-crypto';
import type { AuthAuditRecorder } from '../../modules/audit/audit.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const context = { ip: '127.0.0.1', userAgent: 'jest' };

function setup(options: { passwordHash?: string | null; password?: string } = {}) {
  const repository = {
    upsertCredential: jest.fn(async (_userId, input) => ({
      provider: input.provider,
      keyLast4: input.keyLast4,
      status: 'valid',
      lastValidatedAt: '2026-01-03T10:15:00.000Z',
      baseUrl: input.baseUrl,
      customName: input.customName,
      customModels: input.customModels,
    })),
    deleteCredential: jest.fn(async () => undefined),
    findCredential: jest.fn(async () => ({
      provider: 'gemini',
      keyLast4: '1234',
      status: 'valid',
      lastValidatedAt: '2026-01-03T10:15:00.000Z',
      baseUrl: null,
      customName: null,
      customModels: [],
      encryptedKey: 'x.y.z',
      keyVersion: 2,
    })),
    setPreference: jest.fn(async () => undefined),
    listCredentials: jest.fn(async () => []),
    getPreference: jest.fn(async () => null),
  };
  const audit = { record: jest.fn(async () => undefined) } as unknown as jest.Mocked<AuthAuditRecorder>;
  const passwords = {
    hash: jest.fn(async () => 'hash'),
    compare: jest.fn(async (password: string) => password === (options.password ?? 'current-password')),
  };
  const reauth = {
    findAccount: jest.fn(async () => ({
      passwordHash: options.passwordHash === undefined ? 'stored-hash' : options.passwordHash,
    })),
    passwords,
  };
  return {
    service: new AiSettingsService(repository as never, { reauth, audit }),
    repository,
    audit,
    reauth,
  };
}

describe('AiSettingsService step-up re-auth and audit', () => {
  it('rejects session-only key save/delete/preference mutations without step-up proof', async () => {
    const { service, repository } = setup();
    await expect(service.saveKey(userId, 'gemini', { apiKey: 'test-key' }))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(service.deleteKey(userId, 'gemini'))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(service.setPreference(userId, 'gemini', 'gemini-3.5-flash-lite'))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    expect(repository.upsertCredential).not.toHaveBeenCalled();
    expect(repository.deleteCredential).not.toHaveBeenCalled();
    expect(repository.setPreference).not.toHaveBeenCalled();
  });

  it('accepts current password, binds encryption to user/provider, and audits mutations', async () => {
    const { service, repository, audit } = setup();
    const fetchMock = jest.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;
    try {
      const saved = await service.saveKey(
        userId,
        'gemini',
        { apiKey: 'test-key-1234' },
        { password: 'current-password', recentReauth: false },
        context,
      );
      expect(saved.provider).toBe('gemini');
      const payload = repository.upsertCredential.mock.calls[0]?.[1] as unknown as {
        encryptedKey: string;
        keyVersion: number;
      };
      expect(decryptApiKey(payload.encryptedKey, {
        keyVersion: payload.keyVersion,
        userId,
        provider: 'gemini',
      })).toBe('test-key-1234');
    } finally {
      global.fetch = originalFetch;
    }

    await service.deleteKey(userId, 'gemini', { password: 'current-password', recentReauth: false }, context);
    await service.setPreference(
      userId,
      'gemini',
      'gemini-3.5-flash-lite',
      { password: 'current-password', recentReauth: false },
      context,
    );
    expect(audit.record).toHaveBeenNthCalledWith(1, userId, 'ai_key_saved', context);
    expect(audit.record).toHaveBeenNthCalledWith(2, userId, 'ai_key_deleted', context);
    expect(audit.record).toHaveBeenNthCalledWith(3, userId, 'ai_preference_updated', context);
  });

  it('allows Google-only accounts with a recent re-auth session and rejects stale ones', async () => {
    const { service } = setup({ passwordHash: null });
    await expect(service.deleteKey(userId, 'gemini', { recentReauth: false }))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(service.deleteKey(userId, 'gemini', { recentReauth: true }))
      .resolves.toEqual({ provider: 'gemini' });
  });
});
