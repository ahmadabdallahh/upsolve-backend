import type { Pool, PoolClient } from 'pg';
import { runCleanup } from '../../modules/ops/cleanup';
import { outboxBackoffSeconds, processMailOutbox } from '../../modules/mail/outbox-mail.service';
import { renderMetrics } from '../../modules/ops/metrics';
import { GeminiJsonGeneratorAdapter } from '../../modules/ai/gemini-json-generator';
import type { GoogleGenAI } from '@google/genai';

describe('ops modules', () => {
  it('deletes expired verifications, sessions, and old terminal analyses', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        return { rows: [], rowCount: 1 };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;

    const counts = await runCleanup(pool, 30, () => new Date('2026-02-01T00:00:00.000Z'));

    expect(counts).toEqual({ verifications: 1, sessions: 1, analyses: 1 });
    expect(queries.some((query) => query.text.includes('FROM email_verifications'))).toBe(true);
    expect(queries.some((query) => query.text.includes('FROM session'))).toBe(true);
    expect(queries.find((query) => query.text.includes('FROM analyses'))?.values?.[0])
      .toEqual(new Date('2026-01-02T00:00:00.000Z'));
  });

  it('retries failed outbox mail with backoff until max attempts', async () => {
    expect(outboxBackoffSeconds(1)).toBe(60);
    expect(outboxBackoffSeconds(2)).toBe(120);
    expect(outboxBackoffSeconds(10)).toBe(3_600);

    const updates: Array<{ text: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        if (text.includes('SELECT id, recipient')) {
          return { rows: [{ id: 'm1', recipient: 'a@example.com', subject: 's', body: 'b', attempts: 0 }] };
        }
        updates.push({ text, values });
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;
    const transport = { sendMail: jest.fn().mockRejectedValue(new Error('smtp down')) };

    await expect(processMailOutbox(pool, transport, 'from@example.com')).resolves.toBe(1);
    expect(updates[0]?.values?.slice(0, 3)).toEqual(['m1', 'pending', 1]);
  });

  it('renders prometheus metrics', () => {
    expect(renderMetrics()).toContain('cfai_process_uptime_seconds');
  });

  it('enforces the daily Gemini request budget', async () => {
    const generateContent = jest.fn().mockResolvedValue({ text: '{}', modelVersion: 'm' });
    const adapter = new GeminiJsonGeneratorAdapter(
      { models: { generateContent } } as unknown as Pick<GoogleGenAI, 'models'>,
      'm',
      1,
      () => new Date('2026-01-03T10:00:00.000Z'),
    );
    const signal = new AbortController().signal;

    await adapter.generateJson('p', {} as never, signal);
    await expect(adapter.generateJson('p', {} as never, signal))
      .rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
  });
});
