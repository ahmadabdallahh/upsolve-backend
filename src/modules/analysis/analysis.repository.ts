import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import type {
  AnalysisRecord,
  AnalysisListFilters,
  AnalysisRepository,
  BulkDeleteOutcome,
  CreateAnalysisOutcome,
} from './analysis.types';
import type { AnalysisSelection } from './analysis.selection';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import type { AnalysisSectionCheckpoint } from './analysis.checkpoint';
import { PostgresAnalysisHistoryRepository } from './analysis-history.repository';
import { PostgresAnalysisJobRepository, ANALYSIS_RECOVERY_BATCH_LIMIT } from './analysis-job.repository';
import type { AnalysisCursor, AnalysisHistoryEntry } from './analysis.types';
import { toAnalysisRecord } from './analysis.mapper';
import {
  DEFAULT_ANALYSIS_LEASE_MS,
  completedAtFrom,
  findByIdempotencyKey,
  startInserted,
  updateCompleted,
  userEligibleSql,
} from './analysis.repository.shared';

export class PostgresAnalysisRepository implements AnalysisRepository {
  private readonly history: PostgresAnalysisHistoryRepository;
  private readonly jobs: PostgresAnalysisJobRepository;

  constructor(
    private readonly pool: Pool,
    private readonly runtimeId: string = randomUUID(),
    private readonly leaseMs: number = DEFAULT_ANALYSIS_LEASE_MS,
  ) {
    this.history = new PostgresAnalysisHistoryRepository(pool);
    this.jobs = new PostgresAnalysisJobRepository(pool, runtimeId, leaseMs);
  }

  async createAndStart(
    userId: string,
    codeforcesUsername: string,
    idempotencyKey?: string,
    selection?: AnalysisSelection,
    owner: string = this.runtimeId,
  ): Promise<CreateAnalysisOutcome> {
    return withDatabaseError('analysis_start', () => inTransaction(
      this.pool,
      async (client) => {
        const verified = await client.query<{ id: string }>(userEligibleSql(), [userId]);
        if (!verified.rows[0]) return { outcome: 'unverified' } as const;
        if (idempotencyKey) {
          const existing = await findByIdempotencyKey(client, userId, idempotencyKey);
          if (existing) {
            return { outcome: 'created', record: toAnalysisRecord(existing), created: false } as const;
          }
        }
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO analyses (user_id, codeforces_username, status, idempotency_key, selection)
           VALUES ($1, $2, 'pending', $3, $4::jsonb)
           ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
           RETURNING id`,
          [
            userId,
            codeforcesUsername,
            idempotencyKey ?? null,
            selection ? JSON.stringify(selection) : null,
          ],
        );
        const id = inserted.rows[0]?.id;
        if (!id) {
          if (!idempotencyKey) return { outcome: 'state_conflict' } as const;
          const raced = await findByIdempotencyKey(client, userId, idempotencyKey);
          return raced
            ? { outcome: 'created', record: toAnalysisRecord(raced), created: false } as const
            : { outcome: 'state_conflict' } as const;
        }
        const record = await startInserted(client, id, userId, owner, this.leaseMs);
        return record
          ? { outcome: 'created', record, created: true } as const
          : { outcome: 'state_conflict' } as const;
      },
    ));
  }

  async markCancelled(analysisId: string, userId: string): Promise<void> {
    await withDatabaseError('analysis_cancel', async () => {
      await this.pool.query(
        `UPDATE analyses
         SET status = 'cancelled', started_at = COALESCE(started_at, NOW()),
           lease_owner = NULL, lease_expires_at = NULL
         WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'processing')
           AND lease_owner = $3::uuid`,
        [analysisId, userId, this.runtimeId],
      );
    });
  }

  async markFailed(analysisId: string, userId: string, errorCode: string): Promise<boolean> {
    return withDatabaseError('analysis_fail', async () => {
      const result = await this.pool.query(
        `UPDATE analyses
         SET status = 'failed', error_code = $3, lease_owner = NULL, lease_expires_at = NULL
         WHERE id = $1 AND user_id = $2 AND status = 'processing' AND lease_owner = $4::uuid`,
        [analysisId, userId, errorCode, this.runtimeId],
      );
      return result.rowCount === 1;
    });
  }

  async saveCheckpoint(
    analysisId: string,
    userId: string,
    checkpoint: AnalysisSectionCheckpoint,
  ): Promise<boolean> {
    return withDatabaseError('analysis_checkpoint_save', async () => {
      const result = await this.pool.query(
        `UPDATE analyses
         SET section_checkpoint = $3::jsonb
         WHERE id = $1 AND user_id = $2 AND status = 'processing' AND lease_owner = $4::uuid`,
        [analysisId, userId, JSON.stringify(checkpoint), this.runtimeId],
      );
      return result.rowCount === 1;
    });
  }

  async complete(
    analysisId: string,
    userId: string,
    report: AnalysisReportV1,
    signal?: AbortSignal,
  ): Promise<string | null> {
    return withDatabaseError('analysis_complete', () => inTransaction(
      this.pool,
      async (client) => {
        if (signal?.aborted) throw signal.reason;
        const result = await updateCompleted(client, analysisId, userId, report, this.runtimeId);
        if (signal?.aborted) throw signal.reason;
        return result.rowCount === 1 ? completedAtFrom(result.rows[0]) : null;
      },
    ));
  }

  listOwned(
    userId: string,
    limit: number,
    cursor?: AnalysisCursor,
    filters?: AnalysisListFilters,
  ): Promise<{ entries: AnalysisHistoryEntry[]; hasMore: boolean }> {
    return this.history.listOwned(userId, limit, cursor, filters);
  }

  findOwned(analysisId: string, userId: string): Promise<AnalysisRecord | null> {
    return this.history.findOwned(analysisId, userId);
  }

  deleteOwned(
    analysisId: string,
    userId: string,
  ): Promise<'deleted' | 'not_found' | 'processing'> {
    return this.history.deleteOwned(analysisId, userId);
  }

  bulkDeleteOwned(
    userId: string,
    analysisIds: string[],
  ): Promise<BulkDeleteOutcome> {
    return this.history.bulkDeleteOwned(userId, analysisIds);
  }

  createRetry(
    userId: string,
    original: AnalysisRecord,
    idempotencyKey?: string,
  ): Promise<CreateAnalysisOutcome> {
    return this.jobs.createRetry(userId, original, idempotencyKey);
  }

  cancelActive(analysisId: string, userId: string): Promise<'cancelled' | 'not_found' | 'conflict'> {
    return this.jobs.cancelActive(analysisId, userId);
  }

  findOwnerEmail(userId: string): Promise<string | null> {
    return this.jobs.findOwnerEmail(userId);
  }

  findSavedHandle(userId: string): Promise<string | null> {
    return this.jobs.findSavedHandle(userId);
  }

  renewLease(analysisId: string, userId: string): Promise<boolean> {
    return this.jobs.renewLease(analysisId, userId);
  }

  recoverStale(
    owner: string = this.runtimeId,
    leaseMs: number = this.leaseMs,
    limit: number = ANALYSIS_RECOVERY_BATCH_LIMIT,
  ): Promise<AnalysisRecord[]> {
    return this.jobs.recoverStale(owner, leaseMs, limit);
  }
}
