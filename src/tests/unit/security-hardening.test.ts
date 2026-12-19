import { AIProviderError } from '../../utils/application-error';
import { isPrivateIp, normalizeBaseUrl, AiSettingsService } from '../../modules/ai/ai-settings.service';
import { OpenAiCompatibleJsonGenerator } from '../../modules/ai/openai-compatible-json-generator';
import { GeminiJsonGeneratorAdapter } from '../../modules/ai/gemini-json-generator';
import { runWithTraceContext } from '../../utils/tracing';

const TRACE_CONTEXT = {
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  spanId: '00f067aa0ba902b7',
  traceFlags: '01',
};
const TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

describe('BYOK SSRF guard', () => {
  it('treats loopback, private, mapped IPv6, NAT64, and link-local addresses as private', () => {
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
      'fec0::1',
      'fc00::1',
      'fd00::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      '0:0:0:0:0:ffff:192.168.1.1',
      '64:ff9b::127.0.0.1',
      '64:ff9b::7f00:1',
      '64:ff9b::10.0.0.1',
      '2002:7f00:1::',
      '2002:a00:1::',
      'not-an-ip',
    ]) {
      expect(isPrivateIp(address)).toBe(true);
    }
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateIp('::ffff:8.8.8.8')).toBe(false);
    expect(isPrivateIp('64:ff9b::8.8.8.8')).toBe(false);
    expect(isPrivateIp('2002:808:808::')).toBe(false);
  });

  it('requires HTTPS and public addresses for custom base URLs in production', async () => {
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(normalizeBaseUrl('http://8.8.8.8/v1')).rejects.toMatchObject({ code: 'AI_BASE_URL_INVALID' });
      await expect(normalizeBaseUrl('https://127.0.0.1/v1')).rejects.toMatchObject({ code: 'AI_BASE_URL_INVALID' });
      await expect(normalizeBaseUrl('https://8.8.8.8/v1')).resolves.toBe('https://8.8.8.8/v1');
    } finally {
      if (original === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = original;
    }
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

  it('cancels unread response bodies on error branches', async () => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      status: 404,
      ok: false,
      body: { cancel },
    } as unknown as Response) as unknown as typeof fetch;
    try {
      const generator = new OpenAiCompatibleJsonGenerator({
        provider: 'custom',
        baseUrl: 'https://provider.example/v1',
        apiKey: 'test-key',
        model: 'custom-model',
      });
      await expect(generator.generateJson('prompt', {}, new AbortController().signal))
        .rejects.toMatchObject({ code: 'AI_CONFIGURATION_ERROR' });
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('sends trace headers and cancels unread responses while validating provider keys', async () => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    const fetchMock = jest.fn().mockResolvedValue({
      status: 401,
      body: { cancel },
    } as unknown as Response);
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;
    try {
      const service = new AiSettingsService({ upsertCredential: jest.fn() } as never);
      await runWithTraceContext(TRACE_CONTEXT, async () => {
        await expect(service.saveKey('user', 'gemini', { apiKey: 'test-key' }))
          .rejects.toMatchObject({ code: 'AI_KEY_INVALID' });
      });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        headers: expect.objectContaining({
          traceparent: TRACEPARENT,
          'x-goog-api-key': 'test-key',
        }),
      }));
      const [endpoint] = fetchMock.mock.calls[0] as [string];
      expect(endpoint).toBe('https://generativelanguage.googleapis.com/v1beta/models');
      expect(endpoint).not.toContain('?key=');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('maps Gemini 404 responses to non-retryable configuration errors', async () => {
    const adapter = new GeminiJsonGeneratorAdapter(
      { models: { generateContent: jest.fn().mockRejectedValue({ status: 404 }) } } as never,
      'gemini-test',
    );
    await expect(adapter.generateJson('prompt', {} as never, new AbortController().signal))
      .rejects.toMatchObject({ code: 'AI_CONFIGURATION_ERROR', retryable: false });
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
