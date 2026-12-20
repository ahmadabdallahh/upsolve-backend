import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import type {
  AnalysisRecord,
  CreateAnalysisOutcome,
} from './analysis.types';
import type { AnalysisRecordRow } from './analysis.mapper';
import { toAnalysisRecord } from './analysis.mapper';
import {
  ANALYSIS_RECORD_COLUMNS,
  DEFAULT_ANALYSIS_LEASE_MS,
  findByIdempotencyKey,
  startInserted,
  userEligibleSql,
} from './analysis.repository.shared';

export const ANALYSIS_RECOVERY_BATCH_LIMIT = 20;

export class PostgresAnalysisJobRepository {
  constructor(
    private readonly pool: Pool,
    private readonly owner: string = randomUUID(),
    private readonly leaseMs: number = DEFAULT_ANALYSIS_LEASE_MS,
  ) {}

  async createRetry(
    userId: string,
    original: AnalysisRecord,
    idempotencyKey?: string,
  ): Promise<CreateAnalysisOutcome> {
    return withDatabaseError('analysis_retry_create', () => inTransaction(
      this.pool,
      async (client) => {
        const eligible = await client.query<{ id: string }>(userEligibleSql(), [userId]);
        if (!eligible.rows[0]) return { outcome: 'unverified' } as const;
        if (idempotencyKey) {
          const existing = await findByIdempotencyKey(client, userId, idempotencyKey);
          if (existing) {
            return { outcome: 'created', record: toAnalysisRecord(existing), created: false } as const;
          }
        }
        const id = await insertRetryRow(client, userId, original, idempotencyKey);
        if (!id) {
          if (!idempotencyKey) return { outcome: 'state_conflict' } as const;
          const raced = await findByIdempotencyKey(client, userId, idempotencyKey);
          return raced
            ? { outcome: 'created', record: toAnalysisRecord(raced), created: false } as const
            : { outcome: 'state_conflict' } as const;
        }
        const record = await startInserted(client, id, userId, this.owner, this.leaseMs);
        return record
          ? { outcome: 'created', record, created: true } as const
          : { outcome: 'state_conflict' } as const;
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
           SET status = 'cancelled', started_at = COALESCE(started_at, NOW()),
             lease_owner = NULL, lease_expires_at = NULL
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

  renewLease(
    analysisId: string,
    userId: string,
    owner: string = this.owner,
    leaseMs: number = this.leaseMs,
  ): Promise<boolean> {
    return withDatabaseError('analysis_lease_renew', async () => {
      const result = await this.pool.query(
        `UPDATE analyses
         SET lease_expires_at = NOW() + ($4::bigint * INTERVAL '1 millisecond')
         WHERE id = $1 AND user_id = $2
           AND status = 'processing' AND lease_owner = $3::uuid`,
        [analysisId, userId, owner, leaseMs],
      );
      return result.rowCount === 1;
    });
  }

  recoverStale(
    owner: string = this.owner,
    leaseMs: number = this.leaseMs,
    limit: number = ANALYSIS_RECOVERY_BATCH_LIMIT,
  ): Promise<AnalysisRecord[]> {
    return withDatabaseError('analysis_stale_recover', () => inTransaction(
      this.pool,
      async (client) => {
        const locked = await client.query<{ id: string }>(
          `SELECT id FROM analyses
           WHERE status IN ('pending', 'processing')
             AND (lease_expires_at IS NULL OR lease_expires_at < NOW())
           ORDER BY created_at ASC, id ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED`,
          [limit],
        );
        const ids = locked.rows.map(({ id }) => id);
        if (ids.length === 0) return [];
        const recovered = await client.query<AnalysisRecordRow>(
          `UPDATE analyses
           SET status = 'processing',
               lease_owner = $1::uuid,
               lease_expires_at = NOW() + ($3::bigint * INTERVAL '1 millisecond'),
               started_at = COALESCE(started_at, NOW())
           WHERE id = ANY($2::uuid[])
           RETURNING ${ANALYSIS_RECORD_COLUMNS}`,
          [owner, ids, leaseMs],
        );
        return recovered.rows.map(toAnalysisRecord);
      },
    ));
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
       (user_id, codeforces_username, status, idempotency_key, retried_from_analysis_id, selection,
        section_checkpoint)
     VALUES ($1, $2, 'pending', $3, $4, $5::jsonb, $6::jsonb)
     ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      userId,
      original.codeforcesUsername,
      idempotencyKey ?? null,
      original.id,
      original.selection ? JSON.stringify(original.selection) : null,
      original.sectionCheckpoint ? JSON.stringify(original.sectionCheckpoint) : null,
    ],
  );
  return inserted.rows[0]?.id ?? null;
}
