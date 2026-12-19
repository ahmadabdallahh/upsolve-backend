import express from 'express';
import request from 'supertest';
import { OpenAiCompatibleJsonGenerator } from '../../modules/ai/openai-compatible-json-generator';
import { tracingMiddleware } from '../../middlewares/tracing.middleware';
import { logger } from '../../utils/logger';
import {
  formatTraceparent,
  generateSpanId,
  generateTraceId,
  getTraceContext,
  getTraceHeaders,
  parseTraceparent,
  runWithTraceContext,
} from '../../utils/tracing';
import { CodeforcesApiRequester } from '../../modules/codeforces/codeforces.request';
import { GeminiJsonGeneratorAdapter } from '../../modules/ai/gemini-json-generator';

const VALID_TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const VALID_SPAN_ID = '00f067aa0ba902b7';

describe('W3C tracing', () => {
  it('parses valid traceparent and rejects malformed values', () => {
    expect(parseTraceparent(`00-${VALID_TRACE_ID}-${VALID_SPAN_ID}-01`)).toEqual({
      traceId: VALID_TRACE_ID,
      parentSpanId: VALID_SPAN_ID,
      traceFlags: '01',
    });
    expect(parseTraceparent(`01-${VALID_TRACE_ID}-${VALID_SPAN_ID}-01`)).toEqual({
      traceId: VALID_TRACE_ID,
      parentSpanId: VALID_SPAN_ID,
      traceFlags: '01',
    });
    expect(parseTraceparent(`01-${VALID_TRACE_ID}-${VALID_SPAN_ID}-01-extra`)).toEqual({
      traceId: VALID_TRACE_ID,
      parentSpanId: VALID_SPAN_ID,
      traceFlags: '01',
    });
    expect(parseTraceparent(`00-${VALID_TRACE_ID}-${VALID_SPAN_ID}-01-extra`)).toBeUndefined();
    expect(parseTraceparent(`ff-${VALID_TRACE_ID}-${VALID_SPAN_ID}-01`)).toBeUndefined();
    expect(parseTraceparent(`00-${'0'.repeat(32)}-${VALID_SPAN_ID}-01`)).toBeUndefined();
    expect(parseTraceparent(`00-${VALID_TRACE_ID}-${'0'.repeat(16)}-01`)).toBeUndefined();
    expect(parseTraceparent(`00-${VALID_TRACE_ID.toUpperCase()}-${VALID_SPAN_ID}-01`)).toBeUndefined();
    expect(parseTraceparent('00-short-01')).toBeUndefined();
    expect(parseTraceparent(undefined)).toBeUndefined();
  });

  it('generates valid trace and span ids', () => {
    const traceId = generateTraceId();
    const spanId = generateSpanId();
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(traceId).not.toBe(generateTraceId());
  });

  it('keeps context across async work and builds outbound headers', async () => {
    expect(getTraceContext()).toBeUndefined();
    expect(getTraceHeaders()).toEqual({});
    const context = { traceId: VALID_TRACE_ID, spanId: VALID_SPAN_ID, traceFlags: '01' };

    await runWithTraceContext(context, async () => {
      await Promise.resolve();
      expect(getTraceContext()).toEqual(context);
      expect(getTraceHeaders()).toEqual({
        traceparent: `00-${VALID_TRACE_ID}-${VALID_SPAN_ID}-01`,
      });
    });
    expect(getTraceContext()).toBeUndefined();
  });

  it('propagates traceparent on outbound AI and Codeforces requests', async () => {
    const context = { traceId: VALID_TRACE_ID, spanId: VALID_SPAN_ID, traceFlags: '01' };
    const expected = `00-${VALID_TRACE_ID}-${VALID_SPAN_ID}-01`;

    const fetcher = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      status: 'OK',
      result: { handle: 'tourist' },
    }), { status: 200 }));
    const requester = new CodeforcesApiRequester({
      fetcher: fetcher as unknown as typeof fetch,
      gate: { wait: async () => undefined },
    });

    const originalFetch = global.fetch;
    const aiFetch = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: '{}' } }],
    }), { status: 200 }));
    global.fetch = aiFetch as unknown as typeof fetch;
    try {
      await runWithTraceContext(context, async () => {
        const signal = new AbortController().signal;
        await expect(requester.getResult('user.info', { handles: 'tourist' }, {
          safeParse: (value: unknown) => ({ success: true, data: value }),
        } as never, signal)).resolves.toBeDefined();
        const generator = new OpenAiCompatibleJsonGenerator({
          provider: 'custom',
          baseUrl: 'https://provider.example/v1',
          apiKey: 'k',
          model: 'm',
        });
        await generator.generateJson('prompt', {}, signal);
      });
    } finally {
      global.fetch = originalFetch;
    }

    expect(fetcher).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({
      headers: expect.objectContaining({ traceparent: expected }),
    }));
    expect(aiFetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: expect.objectContaining({ traceparent: expected }),
    }));
  });

  it('propagates traceparent into Gemini generateContent httpOptions', async () => {
    const context = { traceId: VALID_TRACE_ID, spanId: VALID_SPAN_ID, traceFlags: '01' };
    const expected = `00-${VALID_TRACE_ID}-${VALID_SPAN_ID}-01`;
    const generateContent = jest.fn().mockResolvedValue({ text: '{}', modelVersion: 'm' });
    const adapter = new GeminiJsonGeneratorAdapter(
      { models: { generateContent } } as unknown as Pick<import('@google/genai').GoogleGenAI, 'models'>,
      'm',
    );

    await runWithTraceContext(context, async () => {
      await adapter.generateJson('prompt', {} as never, new AbortController().signal);
    });

    expect(generateContent).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({
        httpOptions: { headers: { traceparent: expected } },
      }),
    }));
  });

  it('adds trace fields to logger JSON', () => {
    const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      runWithTraceContext(
        { traceId: VALID_TRACE_ID, spanId: VALID_SPAN_ID, traceFlags: '01' },
        () => logger.info('unit.event'),
      );
      const entry = JSON.parse(String(infoSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
      expect(entry).toMatchObject({
        event: 'unit.event',
        traceId: VALID_TRACE_ID,
        spanId: VALID_SPAN_ID,
      });
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('middleware echoes trace id, creates a new span id, and generates ids when absent', async () => {
    const app = express();
    app.use(tracingMiddleware);
    app.get('/trace', (_req, res) => {
      res.status(200).json(getTraceContext());
    });

    const incoming = await request(app)
      .get('/trace')
      .set('traceparent', `00-${VALID_TRACE_ID}-${VALID_SPAN_ID}-01`);
    expect(incoming.headers['x-trace-id']).toBe(VALID_TRACE_ID);
    const responseTraceparent = String(incoming.headers.traceparent);
    const parsedResponse = parseTraceparent(responseTraceparent);
    expect(parsedResponse).toMatchObject({
      traceId: VALID_TRACE_ID,
      traceFlags: '01',
    });
    expect(parsedResponse?.parentSpanId).not.toBe(VALID_SPAN_ID);
    expect(incoming.body).toEqual({
      traceId: VALID_TRACE_ID,
      spanId: parsedResponse?.parentSpanId,
      traceFlags: '01',
    });
    expect(formatTraceparent(incoming.body)).toBe(responseTraceparent);

    const generated = await request(app).get('/trace');
    expect(generated.headers['x-trace-id']).toMatch(/^[0-9a-f]{32}$/);
    expect(parseTraceparent(String(generated.headers.traceparent))?.traceId)
      .toBe(generated.headers['x-trace-id']);
  });
});
