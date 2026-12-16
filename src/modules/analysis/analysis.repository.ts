import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import { AnalysisError } from '../../utils/application-error';
import type { CreateAnalysisResult, AnalysisRecord, AnalysisRepository } from './analysis.types';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import { PostgresAnalysisHistoryRepository } from './analysis-history.repository';
import type { AnalysisCursor, AnalysisHistoryEntry } from './analysis.types';
import type { AnalysisRecordRow } from './analysis.mapper';
import { toAnalysisRecord, toIsoString } from './analysis.mapper';

const RECORD_COLUMNS = `id, user_id, codeforces_username, status, full_content, error_code,
  started_at, completed_at, created_at`;

export class PostgresAnalysisRepository implements AnalysisRepository {
  private readonly history: PostgresAnalysisHistoryRepository;

  constructor(private readonly pool: Pool) {
    this.history = new PostgresAnalysisHistoryRepository(pool);
  }

  async createAndStart(
    userId: string,
    codeforcesUsername: string,
    idempotencyKey?: string,
  ): Promise<CreateAnalysisResult | null> {
    return withDatabaseError('analysis_start', () => inTransaction(
      this.pool,
      async (client) => {
        const verified = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE id = $1 AND is_verified = true',
          [userId],
        );
        if (!verified.rows[0]) return null;

        if (idempotencyKey) {
          const existing = await findByIdempotencyKey(client, userId, idempotencyKey);
          if (existing) return { record: toAnalysisRecord(existing), created: false };
        }

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO analyses (user_id, codeforces_username, status, idempotency_key)
           VALUES ($1, $2, 'pending', $3)
           ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
           RETURNING id`,
          [userId, codeforcesUsername, idempotencyKey ?? null],
        );
        const id = inserted.rows[0]?.id;
        if (!id) {
          if (!idempotencyKey) return null;
          const raced = await findByIdempotencyKey(client, userId, idempotencyKey);
          return raced ? { record: toAnalysisRecord(raced), created: false } : null;
        }
        const started = await client.query<AnalysisRecordRow>(
          `UPDATE analyses SET status = 'processing', started_at = NOW()
           WHERE id = $1 AND user_id = $2 AND status = 'pending'
           RETURNING ${RECORD_COLUMNS}`,
          [id, userId],
        );
        const row = started.rows[0];
        return row ? { record: toAnalysisRecord(row), created: true } : null;
      },
    ));
  }

  async markCancelled(analysisId: string, userId: string): Promise<void> {
    await withDatabaseError('analysis_cancel', async () => {
      await this.pool.query(
        `UPDATE analyses
         SET status = 'cancelled', started_at = COALESCE(started_at, NOW())
         WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'processing')`,
        [analysisId, userId],
      );
    });
  }

  async cancelActive(
    analysisId: string,
    userId: string,
  ): Promise<'cancelled' | 'not_found' | 'conflict'> {
    return withDatabaseError('analysis_explicit_cancel', () => inTransaction(
      this.pool,
      async (client) => {
        const selected = await client.query<{ status: AnalysisRecord['status'] }>(
          'SELECT status FROM analyses WHERE id = $1 AND user_id = $2 FOR UPDATE',
          [analysisId, userId],
        );
        const status = selected.rows[0]?.status;
        if (!status) return 'not_found';
        if (status !== 'pending' && status !== 'processing') return 'conflict';
        await client.query(
          `UPDATE analyses
           SET status = 'cancelled', started_at = COALESCE(started_at, NOW())
           WHERE id = $1 AND user_id = $2`,
          [analysisId, userId],
        );
        return 'cancelled';
      },
    ));
  }

  async createRetry(
    userId: string,
    original: AnalysisRecord,
    idempotencyKey?: string,
  ): Promise<CreateAnalysisResult | null> {
    return withDatabaseError('analysis_retry_create', () => inTransaction(
      this.pool,
      async (client) => {
        if (idempotencyKey) {
          const existing = await findByIdempotencyKey(client, userId, idempotencyKey);
          if (existing) return { record: toAnalysisRecord(existing), created: false };
        }
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO analyses
             (user_id, codeforces_username, status, idempotency_key, retried_from_analysis_id)
           VALUES ($1, $2, 'pending', $3, $4)
           ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
           RETURNING id`,
          [userId, original.codeforcesUsername, idempotencyKey ?? null, original.id],
        );
        const id = inserted.rows[0]?.id;
        if (!id) {
          if (!idempotencyKey) return null;
          const raced = await findByIdempotencyKey(client, userId, idempotencyKey);
          return raced ? { record: toAnalysisRecord(raced), created: false } : null;
        }
        const started = await client.query<AnalysisRecordRow>(
          `UPDATE analyses SET status = 'processing', started_at = NOW()
           WHERE id = $1 AND user_id = $2 AND status = 'pending'
           RETURNING ${RECORD_COLUMNS}`,
          [id, userId],
        );
        const row = started.rows[0];
        return row ? { record: toAnalysisRecord(row), created: true } : null;
      },
    ));
  }

  findOwnerEmail(userId: string): Promise<string | null> {
    return withDatabaseError('analysis_owner_email_lookup', async () => {
      const result = await this.pool.query<{ email: string }>(
        'SELECT email FROM users WHERE id = $1',
        [userId],
      );
      return result.rows[0]?.email ?? null;
    });
  }

  findSavedHandle(userId: string): Promise<string | null> {
    return withDatabaseError('analysis_saved_handle_lookup', async () => {
      const result = await this.pool.query<{ codeforces_handle: string | null }>(
        'SELECT codeforces_handle FROM users WHERE id = $1',
        [userId],
      );
      return result.rows[0]?.codeforces_handle ?? null;
    });
  }

  async cancelStale(): Promise<number> {
    return withDatabaseError('analysis_stale_cancel', async () => {
      const result = await this.pool.query(
        `UPDATE analyses
         SET status = 'cancelled', started_at = COALESCE(started_at, NOW())
         WHERE status IN ('pending', 'processing')`,
      );
      return result.rowCount ?? 0;
    });
  }

  async markFailed(analysisId: string, userId: string, errorCode: string): Promise<void> {
    await withDatabaseError('analysis_fail', async () => {
      await this.pool.query(
        `UPDATE analyses SET status = 'failed', error_code = $3
         WHERE id = $1 AND user_id = $2 AND status = 'processing'`,
        [analysisId, userId, errorCode],
      );
    });
  }

  async complete(
    analysisId: string,
    userId: string,
    report: AnalysisReportV1,
    signal?: AbortSignal,
  ): Promise<string> {
    const completedAt = await withDatabaseError('analysis_complete', async () => inTransaction(
      this.pool,
      async (client) => {
        if (signal?.aborted) throw signal.reason;
        const result = await updateCompleted(client, analysisId, userId, report);
        if (signal?.aborted) throw signal.reason;
        const row = result.rows[0];
        return result.rowCount === 1 && row ? toIsoString(row.completed_at) : null;
      },
    ));
    if (!completedAt) throw new AnalysisError('ANALYSIS_STATE_CONFLICT');
    return completedAt;
  }

  async listOwned(
    userId: string,
    limit: number,
    cursor?: AnalysisCursor,
  ): Promise<{ entries: AnalysisHistoryEntry[]; hasMore: boolean }> {
    return this.history.listOwned(userId, limit, cursor);
  }

  findOwned(analysisId: string, userId: string): Promise<AnalysisRecord | null> {
    return this.history.findOwned(analysisId, userId);
  }

  async deleteOwned(
    analysisId: string,
    userId: string,
  ): Promise<'deleted' | 'not_found' | 'processing'> {
    return this.history.deleteOwned(analysisId, userId);
  }
}

async function findByIdempotencyKey(
  client: PoolClient,
  userId: string,
  idempotencyKey: string,
): Promise<AnalysisRecordRow | null> {
  const result = await client.query<AnalysisRecordRow>(
    `SELECT ${RECORD_COLUMNS}
     FROM analyses WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, idempotencyKey],
  );
  return result.rows[0] ?? null;
}

async function updateCompleted(
  client: PoolClient,
  analysisId: string,
  userId: string,
  report: AnalysisReportV1,
) {
  return client.query<{ completed_at: Date | string }>(
    `UPDATE analyses
     SET status = 'completed', full_content = $3::jsonb, completed_at = NOW()
     WHERE id = $1 AND user_id = $2 AND status = 'processing'
     RETURNING completed_at`,
    [analysisId, userId, JSON.stringify(report)],
  );
}

