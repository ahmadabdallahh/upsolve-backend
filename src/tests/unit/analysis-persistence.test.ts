import type { Pool, PoolClient } from 'pg';
import type { AnalysisRecord } from '../../modules/analysis/analysis.types';
import { PostgresAnalysisRepository } from '../../modules/analysis/analysis.repository';
import { PostgresAnalysisJobRepository } from '../../modules/analysis/analysis-job.repository';
import { PostgresAnalysisHistoryRepository } from '../../modules/analysis/analysis-history.repository';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const otherId = 'b1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

const original: AnalysisRecord = {
  id: analysisId,
  userId,
  codeforcesUsername: 'tourist',
  selection: { contestIds: [10, 20] },
  status: 'failed',
  fullContent: null,
  errorCode: 'ANALYSIS_FAILED',
  startedAt: '2026-01-03T10:15:00.000Z',
  completedAt: null,
  createdAt: '2026-01-03T10:15:00.000Z',
};

function makeTransactionPool(
  handler: (sql: string, values?: unknown[]) => unknown,
): { pool: Pool; calls: Array<{ sql: string; values?: unknown[] }>; client: PoolClient } {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    query: jest.fn(async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      return handler(sql, values);
    }),
    release: jest.fn(),
  } as unknown as PoolClient;
  const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
  return { pool, calls, client };
}

function recordRow(selection: unknown = null): Record<string, unknown> {
  return {
    id: analysisId,
    user_id: userId,
    codeforces_username: 'tourist',
    selection,
    status: 'processing',
    full_content: null,
    error_code: null,
    started_at: '2026-01-03T10:15:00.000Z',
    completed_at: null,
    created_at: '2026-01-03T10:15:00.000Z',
  };
}

describe('analysis selection persistence', () => {
  it('inserts the normalized selection when starting an analysis', async () => {
    let insertValues: unknown[] | undefined;
    const { pool } = makeTransactionPool((sql, values) => {
      if (sql.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      if (sql.startsWith('INSERT INTO analyses')) {
        insertValues = values;
        return { rows: [{ id: analysisId }] };
      }
      if (sql.startsWith('UPDATE analyses')) {
        return { rows: [recordRow({ contestIds: [10, 20] })] };
      }
      return { rows: [] };
    });
    const repo = new PostgresAnalysisRepository(pool);

    const result = await repo.createAndStart(
      userId,
      'tourist',
      undefined,
      { contestIds: [10, 20] },
    );

    expect(insertValues).toEqual([
      userId,
      'tourist',
      null,
      JSON.stringify({ contestIds: [10, 20] }),
    ]);
    expect(result).toMatchObject({ outcome: 'created', created: true });
    expect(result.outcome === 'created' ? result.record.selection : null).toEqual({ contestIds: [10, 20] });
  });

  it('preserves the original selection when inserting a retry', async () => {
    let insertValues: unknown[] | undefined;
    const { pool } = makeTransactionPool((sql, values) => {
      if (sql.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      if (sql.startsWith('INSERT INTO analyses')) {
        insertValues = values;
        return { rows: [{ id: otherId }] };
      }
      if (sql.startsWith('UPDATE analyses')) {
        return { rows: [{ ...recordRow(original.selection), id: otherId }] };
      }
      return { rows: [] };
    });
    const jobs = new PostgresAnalysisJobRepository(pool);

    const result = await jobs.createRetry(userId, original, undefined);

    expect(insertValues).toEqual([
      userId,
      'tourist',
      null,
      analysisId,
      JSON.stringify({ contestIds: [10, 20] }),
      null,
    ]);
    expect(result).toMatchObject({ outcome: 'created', created: true });
    expect(result.outcome === 'created' ? result.record.selection : null).toEqual({ contestIds: [10, 20] });
  });

  it('checks verified and active users before inserting a retry', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id FROM users')) return { rows: [] };
      return { rows: [{ id: otherId }] };
    });
    const jobs = new PostgresAnalysisJobRepository(pool);

    await expect(jobs.createRetry(userId, original)).resolves.toEqual({ outcome: 'unverified' });
    const userQuery = calls.find(({ sql }) => sql.startsWith('SELECT id FROM users'));
    expect(userQuery?.sql).toContain('is_verified = true');
    expect(userQuery?.sql).toContain('deactivated_at IS NULL');
    expect(calls.some(({ sql }) => sql.startsWith('INSERT INTO analyses'))).toBe(false);
  });

  it('reports state conflict when a created row cannot transition to processing', async () => {
    const { pool } = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      if (sql.startsWith('INSERT INTO analyses')) return { rows: [{ id: analysisId }] };
      if (sql.startsWith('UPDATE analyses')) return { rows: [] };
      return { rows: [] };
    });
    const repo = new PostgresAnalysisRepository(pool);

    await expect(repo.createAndStart(userId, 'tourist'))
      .resolves.toEqual({ outcome: 'state_conflict' });
  });

  it('writes an owned lease when starting a created analysis', async () => {
    let startCall: { sql: string; values?: unknown[] } | undefined;
    const { pool } = makeTransactionPool((sql, values) => {
      if (sql.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      if (sql.startsWith('INSERT INTO analyses')) return { rows: [{ id: analysisId }] };
      if (sql.startsWith('UPDATE analyses')) {
        startCall = { sql, values };
        return { rows: [recordRow()] };
      }
      return { rows: [] };
    });
    const runtimeId = '11111111-1111-4111-8111-111111111111';
    const repo = new PostgresAnalysisRepository(pool, runtimeId, 1234);

    await repo.createAndStart(userId, 'tourist');

    expect(startCall?.sql).toContain('lease_owner = $3::uuid');
    expect(startCall?.sql).toContain("lease_expires_at = NOW() + ($4::bigint * INTERVAL '1 millisecond')");
    expect(startCall?.values).toEqual([analysisId, userId, runtimeId, 1234]);
  });
});

describe('analysis lease recovery and conditional transitions', () => {
  it('claims stale rows with a locking transaction and writes owner/expiry', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id FROM analyses')) return { rows: [{ id: analysisId }] };
      if (sql.startsWith('UPDATE analyses')) {
        return { rows: [recordRow()], rowCount: 1 };
      }
      return { rows: [] };
    });
    const owner = '22222222-2222-4222-8222-222222222222';
    const jobs = new PostgresAnalysisJobRepository(pool);

    const recovered = await jobs.recoverStale(owner, 60_000);

    expect(recovered).toHaveLength(1);
    expect(calls[0]?.sql).toBe('BEGIN');
    const select = calls.find(({ sql }) => sql.startsWith('SELECT id FROM analyses'));
    expect(select?.sql).toContain('lease_expires_at IS NULL OR lease_expires_at < NOW()');
    expect(select?.sql).toContain('LIMIT $1');
    expect(select?.sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(select?.values).toEqual([20]);
    const update = calls.find(({ sql }) => sql.startsWith('UPDATE analyses') && sql.includes('lease_owner = $1::uuid'));
    expect(update?.sql).toContain("NOW() + ($3::bigint * INTERVAL '1 millisecond')");
    expect(update?.values).toEqual([owner, [analysisId], 60_000]);
    expect(calls.at(-1)?.sql).toBe('COMMIT');
  });

  it('returns no records without updating when no stale rows are lockable', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id FROM analyses')) return { rows: [] };
      return { rows: [] };
    });
    const jobs = new PostgresAnalysisJobRepository(pool);

    await expect(jobs.recoverStale('22222222-2222-4222-8222-222222222222'))
      .resolves.toEqual([]);
    expect(calls.some(({ sql }) => sql.startsWith('UPDATE analyses'))).toBe(false);
    expect(calls.at(-1)?.sql).toBe('COMMIT');
  });

  it('clears the lease on completion, failure, and cancellation and reports state races', async () => {
    const updates: string[] = [];
    const pool = {
      query: jest.fn(async (sql: string) => {
        updates.push(sql);
        if (sql.includes("status = 'failed'")) return { rowCount: 0, rows: [] };
        return { rows: [] };
      }),
    } as unknown as Pool;
    const repo = new PostgresAnalysisRepository(pool);

    await repo.markFailed(analysisId, userId, 'ANALYSIS_FAILED');
    await repo.markCancelled(analysisId, userId);
    expect(updates.every((sql) => sql.includes('lease_owner = NULL') && sql.includes('lease_expires_at = NULL')))
      .toBe(true);

    const { pool: txPool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('UPDATE analyses')) return { rowCount: 0, rows: [] };
      return { rows: [] };
    });
    const txRepo = new PostgresAnalysisRepository(txPool);
    await expect(txRepo.complete(analysisId, userId, {} as never)).resolves.toBeNull();
    const completeUpdate = calls.find(({ sql }) => sql.includes("status = 'completed'"));
    expect(completeUpdate?.sql).toContain('lease_owner = NULL');
    expect(completeUpdate?.sql).toContain('lease_expires_at = NULL');
    expect(completeUpdate?.sql).toContain('lease_owner = $4::uuid');
    expect(completeUpdate?.sql).toContain('section_checkpoint = NULL');

    const failingPool = {
      query: jest.fn(async () => ({ rowCount: 1 })),
    } as unknown as Pool;
    await expect(new PostgresAnalysisRepository(failingPool).markFailed(analysisId, userId, 'X'))
      .resolves.toBe(true);
    const owner = '33333333-3333-4333-8333-333333333333';
    const fencedPool = {
      query: jest.fn(async () => ({ rowCount: 1 })),
    } as unknown as Pool;
    const fencedRepo = new PostgresAnalysisRepository(fencedPool, owner);
    await fencedRepo.markFailed(analysisId, userId, 'X');
    await fencedRepo.markCancelled(analysisId, userId);
    await expect(fencedRepo.saveCheckpoint(analysisId, userId, {
      outputs: { performance: { summary: 'ready', observations: [] } },
    })).resolves.toBe(true);
    const fencedCalls = (fencedPool.query as jest.Mock).mock.calls as Array<[string, unknown[]]>;
    expect(fencedCalls[0]?.[0]).toContain('AND lease_owner = $4::uuid');
    expect(fencedCalls[0]?.[1]?.at(-1)).toBe(owner);
    expect(fencedCalls[1]?.[0]).toContain('AND lease_owner = $3::uuid');
    expect(fencedCalls[2]?.[0]).toContain('section_checkpoint = $3::jsonb');
    expect(fencedCalls[2]?.[0]).toContain('lease_owner = $4::uuid');
    expect(fencedCalls[2]?.[1]?.at(-1)).toBe(owner);
  });
});

describe('PostgresAnalysisHistoryRepository', () => {
  it('applies case-insensitive handle and status filters and returns selection', async () => {
    const queries: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        queries.push({ sql, values });
        return {
          rows: [{
            ...recordRow({ dateRange: { from: '2024-01-01', to: '2024-01-02' } }),
            full_content: null,
          }],
        };
      }),
    } as unknown as Pool;
    const history = new PostgresAnalysisHistoryRepository(pool);

    const page = await history.listOwned(userId, 5, undefined, {
      status: 'failed',
      handle: 'Tourist',
    });

    expect(queries[0]?.sql).toContain('lower(codeforces_username) = lower($6::text)');
    expect(queries[0]?.sql).toContain("date_trunc('milliseconds', created_at AT TIME ZONE 'UTC') DESC, id DESC");
    expect(queries[0]?.values).toEqual([userId, null, null, 6, 'failed', 'Tourist']);
    expect(page.entries[0]).toMatchObject({
      id: analysisId,
      selection: { dateRange: { from: '2024-01-01', to: '2024-01-02' } },
    });
    expect(page.entries[0]).not.toHaveProperty('fullContent');
  });

  it('atomically locks, validates, and deletes owned analyses in input order', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id, status FROM analyses')) {
        return {
          rows: [
            { id: otherId, status: 'completed' },
            { id: analysisId, status: 'pending' },
          ],
        };
      }
      if (sql.startsWith('DELETE FROM analyses')) return { rowCount: 2 };
      return { rows: [] };
    });
    const history = new PostgresAnalysisHistoryRepository(pool);

    const outcome = await history.bulkDeleteOwned(userId, [analysisId, otherId]);

    expect(outcome).toBe('deleted');
    expect(calls.some(({ sql }) => sql.includes('FOR UPDATE'))).toBe(true);
    expect(calls.some(({ sql }) => sql.startsWith('DELETE FROM analyses'))).toBe(true);
    expect(calls[0]?.sql).toBe('BEGIN');
    expect(calls.at(-1)?.sql).toBe('COMMIT');
  });

  it('does not delete when an owned analysis is missing or any selection is processing', async () => {
    const missing = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id, status FROM analyses')) {
        return { rows: [{ id: analysisId, status: 'completed' }] };
      }
      return { rows: [] };
    });
    const missingOutcome = await new PostgresAnalysisHistoryRepository(missing.pool)
      .bulkDeleteOwned(userId, [analysisId, otherId]);
    expect(missingOutcome).toBe('not_found');
    expect(missing.calls.some(({ sql }) => sql.startsWith('DELETE FROM analyses'))).toBe(false);

    const processing = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id, status FROM analyses')) {
        return {
          rows: [
            { id: analysisId, status: 'completed' },
            { id: otherId, status: 'processing' },
          ],
        };
      }
      return { rows: [] };
    });
    const processingOutcome = await new PostgresAnalysisHistoryRepository(processing.pool)
      .bulkDeleteOwned(userId, [analysisId, otherId]);
    expect(processingOutcome).toBe('processing');
    expect(processing.calls.some(({ sql }) => sql.startsWith('DELETE FROM analyses'))).toBe(false);
  });
});
