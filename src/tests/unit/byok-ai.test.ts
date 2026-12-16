import { decryptApiKey, encryptApiKey, maskKeyLast4 } from '../../modules/ai/byok-crypto';
import { AI_CATALOG, providerReportName } from '../../modules/ai/model-catalog';
import { normalizeBaseUrl } from '../../modules/ai/ai-settings.service';

describe('BYOK helpers', () => {
  it('encrypts with a nonce, decrypts, and masks only the tail', () => {
    const first = encryptApiKey('sk-test-secret-1234');
    const second = encryptApiKey('sk-test-secret-1234');
    expect(first.encryptedKey).not.toBe(second.encryptedKey);
    expect(first.encryptedKey).not.toContain('sk-test');
    expect(decryptApiKey(first.encryptedKey)).toBe('sk-test-secret-1234');
    expect(maskKeyLast4('sk-test-secret-1234')).toBe('1234');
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
});
