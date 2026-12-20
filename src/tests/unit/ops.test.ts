import type { Pool, PoolClient } from 'pg';
import type { GoogleGenAI } from '@google/genai';
import { cleanupIfDue, resetCleanupScheduleForTests, runCleanup } from '../../modules/ops/cleanup';
import { processMailOutbox, outboxBackoffSeconds } from '../../modules/mail/outbox-mail.service';
import { escapeLabelValue, metricsMiddleware, normalizeMethod, renderMetrics } from '../../modules/ops/metrics';
import { GeminiJsonGeneratorAdapter } from '../../modules/ai/gemini-json-generator';
import { GeminiAnalysisInterpreter } from '../../modules/ai/analysis-interpreter';
import { InMemoryGeminiBudget, PostgresGeminiBudget } from '../../modules/ai/gemini-budget';
import { userScopedBudget } from '../../modules/ai/ai-user-quota';
import { OutboxMailService } from '../../modules/mail/outbox-mail.service';
import type { MailMessage } from '../../modules/mail/mail.types';
import type { SectionInputs } from '../../modules/ai/ai.types';
import { collectBackendHealth } from '../../modules/ops/health';
import { mailProviderStatus } from '../../config/mailer';

const performanceInput: SectionInputs['performance'] = {
  activityMetrics: {
    submissionCount: 20,
    acceptedSubmissionCount: 10,
    failedSubmissionCount: 8,
    unjudgedSubmissionCount: 2,
    nonAcceptedSubmissionCount: 10,
    uniqueProblemsAttempted: 8,
    uniqueProblemsSolved: 5,
    activeDays: 4,
    observedDays: 7,
    submissionAcceptanceRate: 0.5,
    uniqueProblemSolveRate: 0.625,
  },
  performanceMetrics: {
    averageAcceptedAttemptsPerSolvedProblem: 2,
    medianAcceptedAttemptsPerSolvedProblem: 2,
    averageSolveDurationSeconds: 100,
    contestCount: 3,
  },
};

describe('ops modules', () => {
  it('deletes expired verifications, sessions, old terminal analyses, and old gemini usage', async () => {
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

    expect(counts).toEqual({
      verifications: 1,
      sessions: 1,
      analyses: 1,
      geminiUsage: 1,
      geminiUserDailyUsage: 1,
      mailOutbox: 1,
      authEvents: 1,
      adminAuditEvents: 1,
      twoFactorChallenges: 1,
      trainingPlans: 1,
      trainingDigests: 1,
      unverifiedUsers: 1,
    });
    expect(queries.find((query) => query.text.includes('FROM email_verifications'))?.values)
      .toEqual([new Date('2026-02-01T00:00:00.000Z'), 1_000]);
    expect(queries.find((query) => query.text.includes('FROM session'))?.values)
      .toEqual([new Date('2026-02-01T00:00:00.000Z'), 1_000]);
    const analysesQuery = queries.find((query) => query.text.includes('FROM analyses'));
    expect(analysesQuery?.values).toEqual([new Date('2026-01-02T00:00:00.000Z'), 1_000]);
    expect(analysesQuery?.text).toContain('COALESCE(completed_at, created_at)');
    const userUsageQuery = queries.find((query) => query.text.includes('FROM gemini_user_daily_usage'));
    expect(userUsageQuery?.values).toEqual([new Date('2026-01-02T00:00:00.000Z'), 1_000]);
    expect(queries.find((query) => query.text.includes('FROM mail_outbox'))?.values)
      .toEqual([new Date('2026-01-02T00:00:00.000Z'), 1_000]);
    expect(queries.find((query) => query.text.includes('FROM auth_events'))?.values)
      .toEqual([new Date('2025-11-03T00:00:00.000Z'), 1_000]);
    expect(queries.find((query) => query.text.includes('FROM admin_audit_events'))?.values)
      .toEqual([new Date('2025-02-01T00:00:00.000Z'), 1_000]);
    const challengesQuery = queries.find((query) => query.text.includes('FROM two_factor_challenges'));
    expect(challengesQuery?.text).toContain('expires_at < $1');
    expect(challengesQuery?.text).toContain('consumed_at IS NOT NULL AND consumed_at < $2');
    expect(challengesQuery?.values).toEqual([
      new Date('2026-02-01T00:00:00.000Z'),
      new Date('2026-01-02T00:00:00.000Z'),
      1_000,
    ]);
    const trainingPlansQuery = queries.find((query) => query.text.includes('FROM training_plans'));
    expect(trainingPlansQuery?.text).toContain("status = 'archived'");
    expect(trainingPlansQuery?.values).toEqual([
      new Date('2025-08-05T00:00:00.000Z'),
      1_000,
    ]);
    const unverifiedQuery = queries.find((query) => query.text.includes('FROM users'));
    expect(unverifiedQuery?.text).toContain('is_verified = false');
    expect(unverifiedQuery?.values).toEqual([
      new Date('2026-01-30T00:00:00.000Z'),
      1_000,
    ]);
  });

  it('runs scheduled cleanup at most once per interval and retries after a day', async () => {
    resetCleanupScheduleForTests();
    const client = {
      query: jest.fn(async () => ({ rows: [], rowCount: 0 })),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
    const start = new Date('2026-02-01T00:00:00.000Z');

    await expect(cleanupIfDue(pool, () => start)).resolves.toMatchObject({ analyses: 0 });
    await expect(cleanupIfDue(pool, () => new Date(start.getTime() + 60_000))).resolves.toBeUndefined();
    expect(pool.connect).toHaveBeenCalledTimes(1);

    await expect(cleanupIfDue(pool, () => new Date(start.getTime() + 24 * 60 * 60 * 1_000)))
      .resolves.toMatchObject({ analyses: 0 });
    expect(pool.connect).toHaveBeenCalledTimes(2);
    resetCleanupScheduleForTests();
  });

  it('retries failed outbox mail with backoff until max attempts', async () => {
    expect(outboxBackoffSeconds(1)).toBe(10);
    expect(outboxBackoffSeconds(2)).toBe(20);
    expect(outboxBackoffSeconds(10)).toBe(3_600);

    const updates: Array<{ text: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        if (text.includes('FOR UPDATE SKIP LOCKED')) {
          return { rows: [{ id: 'm1', recipient: 'a@example.com', subject: 's', body: 'b', attempts: 0 }] };
        }
        updates.push({ text, values });
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;
    const transport = { sendMail: jest.fn().mockRejectedValue(new Error('smtp down')) };

    const now = new Date('2026-02-01T00:00:00.000Z');
    await expect(processMailOutbox(pool, transport, 'from@example.com', () => now)).resolves.toBe(1);
    expect(updates[0]?.values?.slice(0, 3)).toEqual(['m1', 'pending', 1]);
    const firstRetryAt = updates[0]?.values?.[3] as Date;
    expect(firstRetryAt.getTime() - now.getTime()).toBe(10_000);
    expect(updates[0]?.text).toContain('claimed_at = NULL');
    const claim = (pool.query as jest.Mock).mock.calls[0]?.[0] as string;
    expect(claim).toContain('FOR UPDATE SKIP LOCKED');
    expect(claim).toContain("interval '10 minutes'");
    expect(claim).toContain('ORDER BY next_attempt_at, created_at');
    expect(claim).toContain('claim_token = $3::uuid');
    expect((pool.query as jest.Mock).mock.calls[0]?.[1]).toEqual([
      expect.any(Date),
      20,
      expect.any(String),
    ]);
    expect(updates[0]?.text).toContain('claim_token = $6::uuid');
    expect(updates[0]?.values?.[5]).toEqual(expect.any(String));
  });

  it('redacts the body after successful delivery and on terminal failure', async () => {
    const updates: Array<{ text: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        if (text.includes('FOR UPDATE SKIP LOCKED')) {
          return { rows: [{ id: 'm3', recipient: 'a@example.com', subject: 's', body: 'otp=123456', attempts: 4 }] };
        }
        updates.push({ text, values });
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;

    await expect(processMailOutbox(pool, { sendMail: jest.fn().mockResolvedValue(undefined) }, 'from@example.com'))
      .resolves.toBe(1);
    expect(updates[0]?.text).toContain("body = ''");
    expect(updates[0]?.text).toContain('claimed_at = NULL');
    expect(updates[0]?.text).toContain('claim_token = $3::uuid');
    expect(updates[0]?.values?.[0]).toBe('m3');

    updates.length = 0;
    await expect(processMailOutbox(pool, { sendMail: jest.fn().mockRejectedValue(new Error('smtp')) }, 'from@example.com'))
      .resolves.toBe(1);
    expect(updates[0]?.values?.slice(0, 3)).toEqual(['m3', 'failed', 5]);
    expect(updates[0]?.text).toContain("body = CASE WHEN $2 = 'failed' THEN '' ELSE body END");
  });

  it('prevents overlapping outbox processor runs from double-sending', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const pool = {
      query: jest.fn(async (text: string) => {
        if (text.includes('FOR UPDATE SKIP LOCKED')) {
          return { rows: [{ id: 'm2', recipient: 'a@example.com', subject: 's', body: 'b', attempts: 0 }] };
        }
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;
    const transport = { sendMail: jest.fn(async () => { await pending; }) };

    const first = processMailOutbox(pool, transport, 'from@example.com');
    await expect(processMailOutbox(pool, transport, 'from@example.com')).resolves.toBe(0);
    release();
    await expect(first).resolves.toBe(1);
    expect(transport.sendMail).toHaveBeenCalledTimes(1);
  });

  it('includes mail provider availability in backend health', async () => {
    const pool = {
      totalCount: 1,
      idleCount: 1,
      waitingCount: 0,
      options: { max: 5 },
      query: jest.fn().mockResolvedValue({ rows: [{ status: 'pending', count: 2 }] }),
    } as unknown as Pool;

    const health = await collectBackendHealth(pool);

    expect(health.mail).toEqual(mailProviderStatus());
    expect(health.mail.providers.map((provider) => provider.name)).toEqual([
      'agentboxd',
      'resend',
      'sendgrid',
      'smtp',
    ]);
    expect(health.mail.configured).toContain('smtp');
  });

  it('renders prometheus metrics', () => {
    expect(renderMetrics()).toContain('cfai_process_uptime_seconds');
  });

  it('whitelists metric methods and escapes prometheus label values', () => {
    expect(normalizeMethod('get')).toBe('GET');
    expect(normalizeMethod('BREW')).toBe('OTHER');
    expect(escapeLabelValue('a"b\\c\nd')).toBe('a\\"b\\\\c\\nd');
    let finish: (() => void) | undefined;
    const response = {
      statusCode: 204,
      on: jest.fn((event: string, callback: () => void) => {
        if (event === 'finish') finish = callback;
      }),
    };
    const next = jest.fn();
    metricsMiddleware({ method: 'BREW' } as never, response as never, next);
    finish?.();
    expect(next).toHaveBeenCalled();
    expect(renderMetrics()).toContain('cfai_http_requests_total{method="OTHER",status="204"} 1');
  });

  it('enforces the daily Gemini request budget in memory', async () => {
    const generateContent = jest.fn().mockResolvedValue({ text: '{}', modelVersion: 'm' });
    const adapter = new GeminiJsonGeneratorAdapter(
      { models: { generateContent } } as unknown as Pick<GoogleGenAI, 'models'>,
      'm',
      new InMemoryGeminiBudget(1, () => new Date('2026-01-03T10:00:00.000Z')),
    );
    const signal = new AbortController().signal;

    await adapter.generateJson('p', {} as never, signal);
    await expect(adapter.generateJson('p', {} as never, signal))
      .rejects.toMatchObject({ code: 'AI_BUDGET_EXCEEDED' });
  });

  it('refunds Gemini budget when the provider fails and avoids duplicate refunds', async () => {
    const budget = {
      consume: jest.fn().mockResolvedValue(true),
      refund: jest.fn().mockResolvedValue(undefined),
    };
    const generateContent = jest.fn()
      .mockRejectedValueOnce({ status: 500 })
      .mockResolvedValueOnce({ text: '{}', modelVersion: 'm' });
    const adapter = new GeminiJsonGeneratorAdapter(
      { models: { generateContent } } as unknown as Pick<GoogleGenAI, 'models'>,
      'm',
      budget,
    );
    const signal = new AbortController().signal;

    await expect(adapter.generateJson('p', {} as never, signal))
      .rejects.toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE' });
    expect(budget.refund).toHaveBeenCalledTimes(1);

    const success = await adapter.generateJson('p', {} as never, signal);
    await success.refund?.();
    await success.refund?.();
    await adapter.refund?.();
    expect(budget.refund).toHaveBeenCalledTimes(2);
    expect(budget.consume).toHaveBeenCalledTimes(2);
  });

  it('keeps per-call refund state isolated on a shared adapter', async () => {
    const budget = {
      consume: jest.fn().mockResolvedValue(true),
      refund: jest.fn().mockResolvedValue(undefined),
    };
    const resolvers: Array<(value: { text: string; modelVersion: string }) => void> = [];
    const generateContent = jest.fn().mockImplementation(() => new Promise((resolve) => {
      resolvers.push(resolve as (value: { text: string; modelVersion: string }) => void);
    }));
    const adapter = new GeminiJsonGeneratorAdapter(
      { models: { generateContent } } as unknown as Pick<GoogleGenAI, 'models'>,
      'm',
      budget,
    );
    const signal = new AbortController().signal;

    const first = adapter.generateJson('a', {} as never, signal);
    const second = adapter.generateJson('b', {} as never, signal);
    await Promise.resolve();
    await Promise.resolve();
    resolvers[0]?.({ text: '{}', modelVersion: 'm' });
    resolvers[1]?.({ text: '{}', modelVersion: 'm' });
    const firstResult = await first;
    const secondResult = await second;

    await firstResult.refund?.();
    await firstResult.refund?.();
    expect(budget.refund).toHaveBeenCalledTimes(1);
    await secondResult.refund?.();
    await secondResult.refund?.();
    expect(budget.refund).toHaveBeenCalledTimes(2);
  });

  it('refunds global and user quota exactly once when the request aborts before provider return', async () => {
    const globalRefund = jest.fn().mockResolvedValue(undefined);
    const userRefund = jest.fn().mockResolvedValue(undefined);
    const quota = {
      consume: jest.fn().mockResolvedValue(true),
      refund: userRefund,
      getUsage: jest.fn(),
    };
    const budget = userScopedBudget(
      'user-1',
      { consume: jest.fn().mockResolvedValue(true), refund: globalRefund },
      quota,
    );
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const generateContent = jest.fn().mockImplementation(
      (args: { config?: { abortSignal?: AbortSignal } }) => new Promise((_resolve, reject) => {
        started();
        args.config?.abortSignal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    );
    const adapter = new GeminiJsonGeneratorAdapter(
      { models: { generateContent } } as unknown as Pick<GoogleGenAI, 'models'>,
      'm',
      budget,
    );
    const interpreter = new GeminiAnalysisInterpreter(adapter);
    const controller = new AbortController();
    const reason = new Error('client disconnected');

    const pending = interpreter.generateSection('performance', performanceInput, controller.signal);
    await startedPromise;
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect(globalRefund).toHaveBeenCalledTimes(1);
    expect(userRefund).toHaveBeenCalledTimes(1);
    expect(userRefund).toHaveBeenCalledWith('user-1');
  });

  it('persists optional headers through the outbox and includes them in delivery', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;
    const outbox = new OutboxMailService(pool, 'https://app.example.com');
    const message: MailMessage = {
      to: 'a@example.com',
      subject: 'Digest',
      text: 'Body',
      headers: {
        'List-Unsubscribe': '<https://app.example.com/api/v1/preferences/unsubscribe/one-click?token=abc>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    };
    await (outbox as unknown as { deliver(input: MailMessage): Promise<void> }).deliver(message);
    expect(queries[0]?.text).toContain('INSERT INTO mail_outbox (recipient, subject, body, headers)');
    expect(queries[0]?.values?.[3]).toBe(JSON.stringify(message.headers));

    const updates: Array<{ text: string; values?: unknown[] }> = [];
    const deliveryPool = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        if (text.includes('FOR UPDATE SKIP LOCKED')) {
          return {
            rows: [{
              id: 'm4',
              recipient: 'a@example.com',
              subject: 'Digest',
              body: 'Body',
              headers: message.headers,
              attempts: 0,
            }],
          };
        }
        updates.push({ text, values });
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;
    const sendMail = jest.fn().mockResolvedValue(undefined);
    await expect(processMailOutbox(deliveryPool, { sendMail }, 'from@example.com')).resolves.toBe(1);
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      headers: message.headers,
    }));
    expect(updates[0]?.text).toContain('headers = NULL');
  });

  it('keeps normal outbox mail without headers unchanged', async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined);
    const pool = {
      query: jest.fn(async (text: string) => {
        if (text.includes('FOR UPDATE SKIP LOCKED')) {
          return {
            rows: [{
              id: 'm5',
              recipient: 'a@example.com',
              subject: 'Verify',
              body: 'body',
              headers: null,
              attempts: 0,
            }],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;
    await expect(processMailOutbox(pool, { sendMail }, 'from@example.com')).resolves.toBe(1);
    const sent = sendMail.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('headers');
  });

  it('increments Postgres Gemini budget only when below limit', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ requests: 1 }] })
      .mockResolvedValueOnce({ rows: [] });
    const budget = new PostgresGeminiBudget(
      { query } as unknown as Pool,
      2,
      () => new Date('2026-01-03T10:00:00.000Z'),
    );

    await expect(budget.consume()).resolves.toBe(true);
    await expect(budget.consume()).resolves.toBe(false);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('WHERE gemini_daily_usage.requests < $2'), [
      '2026-01-03',
      2,
    ]);
  });
});
