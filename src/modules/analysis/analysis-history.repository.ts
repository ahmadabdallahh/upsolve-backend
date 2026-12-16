import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import type { AnalysisCursor, AnalysisHistoryEntry, AnalysisRecord } from './analysis.types';
import { toAnalysisRecord } from './analysis.mapper';
import type { AnalysisRecordRow } from './analysis.mapper';

export class PostgresAnalysisHistoryRepository {
  constructor(private readonly pool: Pool) {}

  async listOwned(
    userId: string,
    limit: number,
    cursor?: AnalysisCursor,
  ): Promise<{ entries: AnalysisHistoryEntry[]; hasMore: boolean }> {
    return withDatabaseError('analysis_history_list', async () => {
      const result = await this.pool.query<AnalysisRecordRow>(
        `SELECT id, user_id, codeforces_username, status, NULL::jsonb AS full_content,
          error_code, started_at, completed_at, created_at
         FROM analyses
         WHERE user_id = $1
           AND ($2::timestamptz IS NULL OR (date_trunc('milliseconds', created_at), id)
           < (date_trunc('milliseconds', $2::timestamptz), $3::uuid))
         ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC
         LIMIT $4`,
        [userId, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1],
      );
      const hasMore = result.rows.length > limit;
      return {
        entries: result.rows.slice(0, limit).map(toHistoryEntry),
        hasMore,
      };
    });
  }

  findOwned(analysisId: string, userId: string): Promise<AnalysisRecord | null> {
    return withDatabaseError('analysis_lookup', async () => {
      const result = await this.pool.query<AnalysisRecordRow>(
        `SELECT id, user_id, codeforces_username, status, full_content, error_code,
          started_at, completed_at, created_at
         FROM analyses WHERE id = $1 AND user_id = $2`,
        [analysisId, userId],
      );
      return result.rows[0] ? toAnalysisRecord(result.rows[0]) : null;
    });
  }

  deleteOwned(analysisId: string, userId: string): Promise<'deleted' | 'not_found' | 'processing'> {
    return withDatabaseError('analysis_delete', () => inTransaction(
      this.pool,
      async (client) => {
        const selected = await client.query<{ status: AnalysisRecordRow['status'] }>(
          'SELECT status FROM analyses WHERE id = $1 AND user_id = $2 FOR UPDATE',
          [analysisId, userId],
        );
        const status = selected.rows[0]?.status;
        if (!status) return 'not_found';
        if (status === 'processing') return 'processing';
        await client.query('DELETE FROM analyses WHERE id = $1 AND user_id = $2', [analysisId, userId]);
        return 'deleted';
      },
    ));
  }
}

function toHistoryEntry(row: AnalysisRecordRow): AnalysisHistoryEntry {
  const { fullContent: _content, ...entry } = toAnalysisRecord(row);
  return entry;
}
