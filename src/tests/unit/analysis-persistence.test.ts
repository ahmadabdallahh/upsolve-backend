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
    expect(result?.created).toBe(true);
    expect(result?.record.selection).toEqual({ contestIds: [10, 20] });
  });

  it('preserves the original selection when inserting a retry', async () => {
    let insertValues: unknown[] | undefined;
    const { pool } = makeTransactionPool((sql, values) => {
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
    ]);
    expect(result?.record.selection).toEqual({ contestIds: [10, 20] });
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
