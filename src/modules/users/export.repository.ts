import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import type { AnalysisRecord } from '../analysis/analysis.types';
import { toAnalysisRecord } from '../analysis/analysis.mapper';
import type { AnalysisRecordRow } from '../analysis/analysis.mapper';

export interface ExportAnalysisCursor {
  createdAt: string;
  id: string;
}

export interface UserExportRepository {
  listAnalyses(userId: string): Promise<AnalysisRecord[]>;
  listAnalysisSummaries?(userId: string): Promise<AnalysisRecord[]>;
  listAnalysesPage?(
    userId: string,
    limit: number,
    cursor?: ExportAnalysisCursor,
  ): Promise<AnalysisRecord[]>;
}

export const EXPORT_ANALYSIS_COLUMNS = `id, user_id, codeforces_username, selection, status, full_content,
  error_code, started_at, completed_at, created_at`;
const EXPORT_SUMMARY_COLUMNS = `id, user_id, codeforces_username, selection, status, NULL::jsonb AS full_content,
  error_code, started_at, completed_at, created_at`;

export class PostgresUserExportRepository implements UserExportRepository {
  constructor(private readonly pool: Pool) {}

  listAnalyses(userId: string): Promise<AnalysisRecord[]> {
    return withDatabaseError('user_export_analyses', async () => {
      const result = await this.pool.query<AnalysisRecordRow>(
        `SELECT ${EXPORT_ANALYSIS_COLUMNS}
         FROM analyses
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC`,
        [userId],
      );
      return result.rows.map(toAnalysisRecord);
    });
  }

  listAnalysesPage(
    userId: string,
    limit: number,
    cursor?: ExportAnalysisCursor,
  ): Promise<AnalysisRecord[]> {
    return withDatabaseError('user_export_analyses_page', async () => {
      const result = cursor
        ? await this.pool.query<AnalysisRecordRow>(
          `SELECT ${EXPORT_ANALYSIS_COLUMNS}
           FROM analyses
           WHERE user_id = $1
             AND (date_trunc('milliseconds', created_at), id)
             < (date_trunc('milliseconds', $3::timestamptz), $4::uuid)
           ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC
           LIMIT $2`,
          [userId, limit, cursor.createdAt, cursor.id],
        )
        : await this.pool.query<AnalysisRecordRow>(
          `SELECT ${EXPORT_ANALYSIS_COLUMNS}
           FROM analyses
           WHERE user_id = $1
           ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC
           LIMIT $2`,
          [userId, limit],
        );
      return result.rows.map(toAnalysisRecord);
    });
  }

  listAnalysisSummaries(userId: string): Promise<AnalysisRecord[]> {
    return withDatabaseError('user_export_analysis_summaries', async () => {
      const result = await this.pool.query<AnalysisRecordRow>(
        `SELECT ${EXPORT_SUMMARY_COLUMNS}
         FROM analyses
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC`,
        [userId],
      );
      return result.rows.map(toAnalysisRecord);
    });
  }
}
