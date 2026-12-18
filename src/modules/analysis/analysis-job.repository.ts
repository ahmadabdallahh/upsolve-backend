import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import type { AnalysisRecord, AnalysisRepository, CreateAnalysisResult } from './analysis.types';
import type { AnalysisRecordRow } from './analysis.mapper';
import { toAnalysisRecord } from './analysis.mapper';
import {
  ANALYSIS_RECORD_COLUMNS,
  findByIdempotencyKey,
  startInserted,
} from './analysis.repository.shared';

export class PostgresAnalysisJobRepository {
  constructor(private readonly pool: Pool) {}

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
        const id = await insertRetryRow(client, userId, original, idempotencyKey);
        if (!id) {
          if (!idempotencyKey) return null;
          const raced = await findByIdempotencyKey(client, userId, idempotencyKey);
          return raced ? { record: toAnalysisRecord(raced), created: false } : null;
        }
        const record = await startInserted(client, id, userId);
        return record ? { record, created: true } : null;
      },
    ));
  }

  cancelActive(analysisId: string, userId: string): Promise<'cancelled' | 'not_found' | 'conflict'> {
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

  findOwnerEmail(userId: string): Promise<string | null> {
    return withDatabaseError('analysis_owner_email_lookup', async () => {
      const result = await this.pool.query<{ email: string }>(
        `SELECT u.email
         FROM users u
         LEFT JOIN user_preferences p ON p.user_id = u.id
         WHERE u.id = $1
           AND u.deactivated_at IS NULL
           AND COALESCE((p.notifications->>'analysisEmails')::boolean, true) = true`,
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

  recoverStale(): Promise<AnalysisRecord[]> {
    return withDatabaseError('analysis_stale_recover', async () => {
      const result = await this.pool.query<AnalysisRecordRow>(
        `UPDATE analyses
         SET status = 'processing', started_at = COALESCE(started_at, NOW())
         WHERE status IN ('pending', 'processing')
         RETURNING ${ANALYSIS_RECORD_COLUMNS}`,
      );
      return result.rows.map(toAnalysisRecord);
    });
  }
}

async function insertRetryRow(
  client: PoolClient,
  userId: string,
  original: AnalysisRecord,
  idempotencyKey?: string,
): Promise<string | null> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO analyses
       (user_id, codeforces_username, status, idempotency_key, retried_from_analysis_id, selection)
     VALUES ($1, $2, 'pending', $3, $4, $5::jsonb)
     ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      userId,
      original.codeforcesUsername,
      idempotencyKey ?? null,
      original.id,
      original.selection ? JSON.stringify(original.selection) : null,
    ],
  );
  return inserted.rows[0]?.id ?? null;
}
