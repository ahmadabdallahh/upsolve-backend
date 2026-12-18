import { AIProviderError } from '../../utils/application-error';
import { isPrivateIp } from '../../modules/ai/ai-settings.service';
import { OpenAiCompatibleJsonGenerator } from '../../modules/ai/openai-compatible-json-generator';

describe('BYOK SSRF guard', () => {
  it('treats loopback, private, mapped IPv6, and link-local addresses as private', () => {
    for (const address of [
      '127.0.0.1',
      '10.0.0.1',
      '169.254.169.254',
      '192.168.1.1',
      '100.64.0.1',
      '198.18.0.1',
      '::1',
      '::',
      'fe80::1',
      'febf::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
    ]) {
      expect(isPrivateIp(address)).toBe(true);
    }
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
  });

  it('rejects redirects instead of following them to internal hosts', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response('', {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/' },
    }));
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;
    try {
      const generator = new OpenAiCompatibleJsonGenerator({
        provider: 'custom',
        baseUrl: 'https://provider.example/v1',
        apiKey: 'test-key',
        model: 'custom-model',
      });
      await expect(generator.generateJson('prompt', {}, new AbortController().signal))
        .rejects.toMatchObject({ code: 'AI_CONFIGURATION_ERROR' });
      expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        redirect: 'manual',
      }));
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('bounds response bytes and caps the model name', async () => {
    const originalFetch = global.fetch;
    try {
      const oversized = new Response(JSON.stringify({
        model: 'm'.repeat(300),
        choices: [{ message: { content: 'y'.repeat(1_000_000) } }],
      }), { status: 200 });
      global.fetch = jest.fn().mockResolvedValue(oversized) as unknown as typeof fetch;
      const generator = new OpenAiCompatibleJsonGenerator({
        provider: 'custom',
        baseUrl: 'https://provider.example/v1',
        apiKey: 'test-key',
        model: 'custom-model',
      });
      await expect(generator.generateJson('prompt', {}, new AbortController().signal))
        .rejects.toBeInstanceOf(AIProviderError);

      global.fetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({
        model: 'm'.repeat(300),
        choices: [{ message: { content: '{}' } }],
      }), { status: 200 })) as unknown as typeof fetch;
      const result = await generator.generateJson('prompt', {}, new AbortController().signal);
      expect(result).toEqual({ text: '{}', model: 'm'.repeat(128) });
    } finally {
      global.fetch = originalFetch;
    }
  });
});
