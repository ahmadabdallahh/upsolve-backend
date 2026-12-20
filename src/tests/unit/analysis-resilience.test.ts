import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { HttpError } from '../../utils/application-error';
import { PostgresAnalysisRepository } from '../../modules/analysis/analysis.repository';
import {
  ANALYSIS_DEADLINE_MS,
  AnalysisService,
  CODEFORCES_BUSY_BASE_DELAY_MS,
  LEASE_HEARTBEAT_INTERVAL_MS,
} from '../../modules/analysis/analysis.service';
import type { AnalysisRecord, AnalysisRepository } from '../../modules/analysis/analysis.types';
import { parseAnalysisCheckpoint } from '../../modules/analysis/analysis.checkpoint';
import { mailDeliveryStub } from '../helpers/fakes';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const record: AnalysisRecord = {
  id: 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
  userId,
  codeforcesUsername: 'tourist',
  selection: null,
  status: 'processing',
  fullContent: null,
  errorCode: null,
  startedAt: '2026-01-03T10:15:00.000Z',
  completedAt: null,
  createdAt: '2026-01-03T10:15:00.000Z',
};

const events = () => ({
  progress: jest.fn(),
  section: jest.fn(),
  complete: jest.fn(),
  error: jest.fn(),
});

function repository(overrides: Partial<AnalysisRepository> = {}): AnalysisRepository & {
  renewLease: jest.Mock;
} {
  return {
    createAndStart: jest.fn(),
    markCancelled: jest.fn().mockResolvedValue(undefined),
    markFailed: jest.fn().mockResolvedValue(true),
    renewLease: jest.fn().mockResolvedValue(true),
    complete: jest.fn().mockResolvedValue('2026-01-03T10:16:00.000Z'),
    listOwned: jest.fn(),
    findOwned: jest.fn().mockResolvedValue(record),
    deleteOwned: jest.fn(),
    bulkDeleteOwned: jest.fn(),
    createRetry: jest.fn(),
    cancelActive: jest.fn(),
    findOwnerEmail: jest.fn(),
    findSavedHandle: jest.fn(),
    recoverStale: jest.fn(),
    ...overrides,
  } as unknown as AnalysisRepository & { renewLease: jest.Mock };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe('analysis lease heartbeat and busy retries', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('renews the processing lease periodically and stops after completion', async () => {
    jest.useFakeTimers();
    let resolveRun!: (value: unknown) => void;
    const pipeline = {
      run: jest.fn(() => new Promise((resolve) => { resolveRun = resolve; })),
    };
    const repo = repository();
    const service = new AnalysisService(repo, pipeline as never, mailDeliveryStub());
    const ev = events();

    const task = service.process(record, userId, new AbortController().signal, ev, 'request-id');
    await flushMicrotasks();
    expect(pipeline.run).toHaveBeenCalledTimes(1);
    expect(repo.renewLease).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(LEASE_HEARTBEAT_INTERVAL_MS);
    await flushMicrotasks();
    expect(repo.renewLease).toHaveBeenCalledTimes(1);
    expect(repo.renewLease).toHaveBeenCalledWith(record.id, userId);

    resolveRun({});
    await task;
    await jest.advanceTimersByTimeAsync(LEASE_HEARTBEAT_INTERVAL_MS * 3);
    await flushMicrotasks();
    expect(repo.renewLease).toHaveBeenCalledTimes(2);
    expect(repo.complete).toHaveBeenCalledTimes(1);
    expect(ev.complete).toHaveBeenCalledTimes(1);
  });

  it('swallows lease renewal failures while processing continues', async () => {
    jest.useFakeTimers();
    let resolveRun!: (value: unknown) => void;
    const pipeline = {
      run: jest.fn(() => new Promise((resolve) => { resolveRun = resolve; })),
    };
    const repo = repository();
    repo.renewLease.mockRejectedValueOnce(new Error('db blip')).mockResolvedValueOnce(true);
    const service = new AnalysisService(repo, pipeline as never, mailDeliveryStub());
    const ev = events();

    const task = service.process(record, userId, new AbortController().signal, ev, 'request-id');
    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(LEASE_HEARTBEAT_INTERVAL_MS);
    await flushMicrotasks();
    expect(repo.renewLease).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(LEASE_HEARTBEAT_INTERVAL_MS);
    await flushMicrotasks();
    expect(repo.renewLease).toHaveBeenCalledTimes(2);

    resolveRun({});
    await task;
    expect(repo.renewLease).toHaveBeenCalledTimes(3);
    expect(repo.complete).toHaveBeenCalledTimes(1);
    expect(ev.error).not.toHaveBeenCalled();
  });

  it('retries transient CODEFORCES_BUSY errors with backoff before completing', async () => {
    jest.useFakeTimers();
    const busy = new HttpError(503, 'CODEFORCES_BUSY', 'busy');
    const pipeline = {
      run: jest.fn()
        .mockRejectedValueOnce(busy)
        .mockRejectedValueOnce(busy)
        .mockResolvedValueOnce({}),
    };
    const repo = repository();
    const service = new AnalysisService(repo, pipeline as never, mailDeliveryStub());
    const ev = events();

    const task = service.process(record, userId, new AbortController().signal, ev, 'request-id');
    await flushMicrotasks();
    expect(pipeline.run).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(CODEFORCES_BUSY_BASE_DELAY_MS);
    await flushMicrotasks();
    expect(pipeline.run).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(CODEFORCES_BUSY_BASE_DELAY_MS * 2);
    await task;

    expect(pipeline.run).toHaveBeenCalledTimes(3);
    expect(repo.complete).toHaveBeenCalledTimes(1);
    expect(repo.markFailed).not.toHaveBeenCalled();
    expect(ev.complete).toHaveBeenCalledTimes(1);
    expect(ev.error).not.toHaveBeenCalled();
  });

  it('marks the analysis failed with CODEFORCES_BUSY after retries are exhausted', async () => {
    jest.useFakeTimers();
    const busy = new HttpError(503, 'CODEFORCES_BUSY', 'busy');
    const pipeline = { run: jest.fn().mockRejectedValue(busy) };
    const repo = repository();
    const service = new AnalysisService(repo, pipeline as never, mailDeliveryStub());
    const ev = events();

    const task = service.process(record, userId, new AbortController().signal, ev, 'request-id');
    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(CODEFORCES_BUSY_BASE_DELAY_MS);
    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(CODEFORCES_BUSY_BASE_DELAY_MS * 2);
    await task;

    expect(pipeline.run).toHaveBeenCalledTimes(3);
    expect(repo.markFailed).toHaveBeenCalledWith(record.id, userId, 'CODEFORCES_BUSY');
    expect(ev.error).toHaveBeenCalledWith(expect.objectContaining({
      code: 'CODEFORCES_BUSY',
      retryable: true,
    }));
    expect(repo.complete).not.toHaveBeenCalled();
  });

  it('cancels during CODEFORCES_BUSY backoff without marking a failure', async () => {
    jest.useFakeTimers();
    const busy = new HttpError(503, 'CODEFORCES_BUSY', 'busy');
    const pipeline = { run: jest.fn().mockRejectedValue(busy) };
    const repo = repository();
    const service = new AnalysisService(repo, pipeline as never, mailDeliveryStub());
    const ev = events();
    const controller = new AbortController();

    const task = service.process(record, userId, controller.signal, ev, 'request-id');
    await flushMicrotasks();
    expect(pipeline.run).toHaveBeenCalledTimes(1);

    controller.abort(new Error('client disconnected'));
    await task;

    expect(pipeline.run).toHaveBeenCalledTimes(1);
    expect(repo.markCancelled).toHaveBeenCalledWith(record.id, userId);
    expect(repo.markFailed).not.toHaveBeenCalled();
    expect(ev.error).toHaveBeenCalledWith(expect.objectContaining({ code: 'ANALYSIS_CANCELLED' }));
  });

  it('aborts work and cancels without marking failed when lease renewal is lost', async () => {
    jest.useFakeTimers();
    const repo = repository({ renewLease: jest.fn().mockResolvedValueOnce(false) });
    const pipeline = {
      run: jest.fn((_record: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })),
    };
    const service = new AnalysisService(repo, pipeline as never, mailDeliveryStub());
    const ev = events();

    const task = service.process(record, userId, new AbortController().signal, ev, 'request-id');
    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(LEASE_HEARTBEAT_INTERVAL_MS);
    await task;

    expect(repo.markFailed).not.toHaveBeenCalled();
    expect(repo.markCancelled).toHaveBeenCalledWith(record.id, userId);
    expect(ev.error).toHaveBeenCalledWith(expect.objectContaining({ code: 'ANALYSIS_CANCELLED' }));
  });

  it('fails with retryable ANALYSIS_TIMEOUT when the overall deadline expires', async () => {
    jest.useFakeTimers();
    const repo = repository();
    const pipeline = {
      run: jest.fn((_record: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })),
    };
    const service = new AnalysisService(repo, pipeline as never, mailDeliveryStub());
    const ev = events();

    const task = service.process(record, userId, new AbortController().signal, ev, 'request-id');
    await flushMicrotasks();
    await jest.advanceTimersByTimeAsync(ANALYSIS_DEADLINE_MS);
    await task;

    expect(repo.markFailed).toHaveBeenCalledWith(record.id, userId, 'ANALYSIS_TIMEOUT');
    expect(ev.error).toHaveBeenCalledWith(expect.objectContaining({
      code: 'ANALYSIS_TIMEOUT',
      retryable: true,
    }));
    expect(repo.markCancelled).not.toHaveBeenCalled();
  });

  it('keeps Vercel maxDuration comfortably above the analysis deadline', () => {
    const vercel = JSON.parse(readFileSync(join(__dirname, '../../../vercel.json'), 'utf8')) as {
      functions: Record<string, { maxDuration?: number }>;
    };
    const maxDurationSeconds = vercel.functions['api/index.ts']?.maxDuration;
    expect(maxDurationSeconds).toBeDefined();
    expect((maxDurationSeconds ?? 0) * 1_000).toBeGreaterThanOrEqual(ANALYSIS_DEADLINE_MS + 60_000);
  });

  it('saves section checkpoints and resumes from a stored checkpoint', async () => {
    const saveCheckpoint = jest.fn().mockResolvedValue(true);
    const repo = repository({ saveCheckpoint });
    const run = jest.fn(async (
      _record: unknown,
      _signal: AbortSignal,
      _events: unknown,
      onSection: (section: 'performance' | 'topics' | undefined) => Promise<void>,
      _interpreters: unknown,
      options: { checkpoint?: unknown; onCheckpoint?: (checkpoint: unknown) => Promise<void> },
    ) => {
      await onSection('performance');
      await options.onCheckpoint?.({ outputs: { performance: { summary: 'x', observations: [] } } });
      return {};
    });
    const service = new AnalysisService(repo, { run } as never, mailDeliveryStub());
    const checkpointed = {
      ...record,
      sectionCheckpoint: {
        outputs: { performance: { summary: 'x', observations: [] } },
        model: 'm',
        provider: 'google-genai' as const,
      },
    };

    await service.process(checkpointed, userId, new AbortController().signal, events(), 'request-id');

    expect(run).toHaveBeenCalledWith(
      checkpointed,
      expect.any(AbortSignal),
      expect.anything(),
      expect.any(Function),
      undefined,
      expect.objectContaining({
        checkpoint: checkpointed.sectionCheckpoint,
        onCheckpoint: expect.any(Function),
      }),
    );
    expect(saveCheckpoint).toHaveBeenCalledWith(
      record.id,
      userId,
      { outputs: { performance: { summary: 'x', observations: [] } } },
    );
    expect(repo.complete).toHaveBeenCalledTimes(1);
  });

  it('parses checkpoint selections backwards compatibly', () => {
    const outputs = { performance: { summary: 'ready', observations: [] } };
    expect(parseAnalysisCheckpoint({ outputs, model: 'm', provider: 'google-genai' }))
      .toEqual({ outputs, model: 'm', provider: 'google-genai' });
    expect(parseAnalysisCheckpoint({
      outputs,
      selection: { provider: 'deepseek', model: 'deepseek-chat' },
    })).toEqual({ outputs, selection: { provider: 'deepseek', model: 'deepseek-chat' } });
    expect(parseAnalysisCheckpoint({
      outputs,
      selection: { provider: 'unknown-provider', model: 'x' },
    })).not.toHaveProperty('selection');
  });

  it('discards a checkpoint when the retry AI selection differs and stores the new selection', async () => {
    const outputs = { performance: { summary: 'old', observations: [] } };
    const saveCheckpoint = jest.fn().mockResolvedValue(true);
    const repo = repository({
      saveCheckpoint,
      findOwned: jest.fn().mockResolvedValue({
        ...record,
        sectionCheckpoint: {
          outputs,
          model: 'gemini-old',
          provider: 'google-genai',
          selection: { provider: 'gemini', model: 'gemini-old' },
        },
      }),
    });
    const aiResolver = { resolve: jest.fn().mockResolvedValue({ primary: { generateSection: jest.fn() } }) };
    const run = jest.fn(async (
      _record: unknown,
      _signal: AbortSignal,
      _events: unknown,
      _onSection: unknown,
      _interpreters: unknown,
      options: { checkpoint?: unknown; onCheckpoint?: (checkpoint: unknown) => Promise<void> },
    ) => {
      expect(options.checkpoint).toBeUndefined();
      await options.onCheckpoint?.({ outputs: { performance: { summary: 'new', observations: [] } } });
      return {};
    });
    const service = new AnalysisService(
      repo,
      { run } as never,
      mailDeliveryStub(),
      aiResolver as never,
    );
    const selection = { provider: 'deepseek' as const, model: 'deepseek-chat' };

    await service.process(
      { ...record, sectionCheckpoint: {
        outputs,
        model: 'gemini-old',
        provider: 'google-genai',
        selection: { provider: 'gemini', model: 'gemini-old' },
      } },
      userId,
      new AbortController().signal,
      events(),
      'request-id',
      selection,
    );

    expect(aiResolver.resolve).toHaveBeenCalledWith(userId, selection);
    expect(run.mock.calls[0]?.[5]?.checkpoint).toBeUndefined();
    expect(saveCheckpoint).toHaveBeenCalledWith(
      record.id,
      userId,
      expect.objectContaining({ selection }),
    );
  });

  it('resumes with the stored checkpoint selection when no retry selection is supplied', async () => {
    const checkpoint = {
      outputs: { performance: { summary: 'ready', observations: [] } },
      model: 'deepseek-chat',
      provider: 'deepseek' as const,
      selection: { provider: 'deepseek' as const, model: 'deepseek-chat' },
    };
    const repo = repository();
    const aiResolver = { resolve: jest.fn().mockResolvedValue({ primary: { generateSection: jest.fn() } }) };
    const run = jest.fn(async (
      _record: unknown,
      _signal: AbortSignal,
      _events: unknown,
      _onSection: unknown,
      _interpreters: unknown,
      options: { checkpoint?: unknown },
    ) => {
      expect(options.checkpoint).toEqual(checkpoint);
      return {};
    });
    const service = new AnalysisService(repo, { run } as never, mailDeliveryStub(), aiResolver as never);

    await service.process(
      { ...record, sectionCheckpoint: checkpoint },
      userId,
      new AbortController().signal,
      events(),
      'request-id',
    );

    expect(aiResolver.resolve).toHaveBeenCalledWith(userId, checkpoint.selection);
  });

  it('awaits completion notification before finishing so serverless freeze cannot drop it', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const repo = repository({
      findOwnerEmail: jest.fn().mockResolvedValue('student@example.com'),
    });
    const mailer = mailDeliveryStub({ sendAnalysisCompleted: jest.fn(() => pending) });
    const pipeline = { run: jest.fn(async () => ({})) };
    const service = new AnalysisService(repo, pipeline as never, mailer);
    let settled = false;
    const task = service.process(
      record, userId, new AbortController().signal, events(), 'request-id',
    ).then(() => { settled = true; });

    await flushMicrotasks();
    expect(mailer.sendAnalysisCompleted).toHaveBeenCalledWith('student@example.com', record.id);
    expect(settled).toBe(false);
    release();
    await task;
    expect(settled).toBe(true);
  });

  it('awaits failure notification before finishing', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const repo = repository({ findOwnerEmail: jest.fn().mockResolvedValue('student@example.com') });
    const mailer = mailDeliveryStub({ sendAnalysisFailed: jest.fn(() => pending) });
    const pipeline = { run: jest.fn().mockRejectedValue(new Error('boom')) };
    const service = new AnalysisService(repo, pipeline as never, mailer);
    let settled = false;
    const task = service.process(
      record, userId, new AbortController().signal, events(), 'request-id',
    ).then(() => { settled = true; });

    await flushMicrotasks();
    expect(mailer.sendAnalysisFailed).toHaveBeenCalledWith('student@example.com', record.id, 'ANALYSIS_FAILED');
    expect(settled).toBe(false);
    release();
    await task;
    expect(settled).toBe(true);
  });

  it('renews only rows still processing and owned by this runtime', async () => {
    const query = jest.fn().mockResolvedValue({ rowCount: 1, rows: [] });
    const repo = new PostgresAnalysisRepository(
      { query } as unknown as Pool,
      '11111111-1111-4111-8111-111111111111',
      300_000,
    );

    await expect(repo.renewLease(record.id, userId)).resolves.toBe(true);

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("status = 'processing' AND lease_owner = $3::uuid");
    expect(sql).toContain("lease_expires_at = NOW() + ($4::bigint * INTERVAL '1 millisecond')");
    expect(values).toEqual([record.id, userId, '11111111-1111-4111-8111-111111111111', 300_000]);
  });
});
