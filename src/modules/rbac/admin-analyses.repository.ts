import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import type { AnalysisRecord, AnalysisStatus } from '../analysis/analysis.types';
import { toAnalysisRecord, type AnalysisRecordRow } from '../analysis/analysis.mapper';
import type {
  AdminAnalysisListFilter,
  AdminAnalysisSummary,
} from './admin.types';
import { toIso, toNullableIso } from './admin.repository.shared';

interface AdminAnalysisRow {
  id: string;
  user_id: string;
  codeforces_username: string;
  status: AnalysisStatus;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  owner_username: string;
  owner_email: string;
}

export class PostgresAdminAnalysesRepository {
  constructor(private readonly pool: Pool) {}

  listAnalyses(
    filter: AdminAnalysisListFilter,
  ): Promise<{ analyses: AdminAnalysisSummary[]; hasMore: boolean }> {
    return withDatabaseError('admin_analysis_list', async () => {
      const result = await this.pool.query<AdminAnalysisRow>(
        `SELECT a.id, a.user_id, a.codeforces_username, a.status,
           a.started_at, a.completed_at, a.created_at,
           u.username AS owner_username, u.email AS owner_email
         FROM analyses a
         JOIN users u ON u.id = a.user_id
         WHERE ($1::uuid IS NULL OR a.user_id = $1::uuid)
           AND ($2::text IS NULL OR a.status = $2::text)
           AND ($3::timestamptz IS NULL OR (date_trunc('milliseconds', a.created_at), a.id)
             < (date_trunc('milliseconds', $3::timestamptz), $4::uuid))
         ORDER BY date_trunc('milliseconds', a.created_at) DESC, a.id DESC
         LIMIT $5`,
        [
          filter.userId ?? null,
          filter.status ?? null,
          filter.cursor?.createdAt ?? null,
          filter.cursor?.id ?? null,
          filter.limit + 1,
        ],
      );
      const hasMore = result.rows.length > filter.limit;
      const analyses = result.rows.slice(0, filter.limit).map((row): AdminAnalysisSummary => ({
        id: row.id,
        userId: row.user_id,
        owner: {
          id: row.user_id,
          username: row.owner_username,
          email: row.owner_email,
        },
        codeforcesUsername: row.codeforces_username,
        status: row.status,
        startedAt: toNullableIso(row.started_at),
        completedAt: toNullableIso(row.completed_at),
        createdAt: toIso(row.created_at),
      }));
      return { analyses, hasMore };
    });
  }

  findAnalysis(analysisId: string): Promise<AnalysisRecord | null> {
    return withDatabaseError('admin_analysis_lookup', async () => {
      const result = await this.pool.query<AnalysisRecordRow>(
        `SELECT id, user_id, codeforces_username, selection, status, full_content, error_code,
           started_at, completed_at, created_at
         FROM analyses
         WHERE id = $1`,
        [analysisId],
      );
      return result.rows[0] ? toAnalysisRecord(result.rows[0]) : null;
    });
  }
}
