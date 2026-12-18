import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import { AnalysisError } from '../../utils/application-error';
import type { CreateAnalysisResult, AnalysisRecord, AnalysisListFilters, AnalysisRepository, BulkDeleteOutcome } from './analysis.types';
import type { AnalysisSelection } from './analysis.selection';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import { PostgresAnalysisHistoryRepository } from './analysis-history.repository';
import { PostgresAnalysisJobRepository } from './analysis-job.repository';
import type { AnalysisCursor, AnalysisHistoryEntry } from './analysis.types';
import type { AnalysisRecordRow } from './analysis.mapper';
import { toAnalysisRecord } from './analysis.mapper';
import {
  RECORD_COLUMNS,
  completedAtFrom,
  findByIdempotencyKey,
  startInserted,
  updateCompleted,
} from './analysis.repository.shared';

export class PostgresAnalysisRepository implements AnalysisRepository {
  private readonly history: PostgresAnalysisHistoryRepository;
  private readonly jobs: PostgresAnalysisJobRepository;

  constructor(private readonly pool: Pool) {
    this.history = new PostgresAnalysisHistoryRepository(pool);
    this.jobs = new PostgresAnalysisJobRepository(pool);
  }

  async createAndStart(
    userId: string,
    codeforcesUsername: string,
    idempotencyKey?: string,
    selection?: AnalysisSelection,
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
          if (!idempotencyKey) return null;
          const raced = await findByIdempotencyKey(client, userId, idempotencyKey);
          return raced ? { record: toAnalysisRecord(raced), created: false } : null;
        }
        const record = await startInserted(client, id, userId);
        return record ? { record, created: true } : null;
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
        return result.rowCount === 1 ? completedAtFrom(row) : null;
      },
    ));
    if (!completedAt) throw new AnalysisError('ANALYSIS_STATE_CONFLICT');
    return completedAt;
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
  ): Promise<CreateAnalysisResult | null> {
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

  recoverStale(): Promise<AnalysisRecord[]> {
    return this.jobs.recoverStale();
  }
}
