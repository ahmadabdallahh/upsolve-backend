import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import { toAnalysisRecord, type AnalysisRecordRow } from './analysis.mapper';
import type { AnalysisRecord, AnalysisShareRecord, AnalysisShareRepository } from './analysis.types';

export class PostgresAnalysisShareRepository implements AnalysisShareRepository {
  constructor(private readonly pool: Pool) {}

  async createOrGet(analysisId: string, token: string): Promise<AnalysisShareRecord> {
    return withDatabaseError('analysis_share_create', async () => {
      await this.pool.query(
        `INSERT INTO analysis_shares (analysis_id, token)
         VALUES ($1, $2)
         ON CONFLICT (analysis_id) DO NOTHING`,
        [analysisId, token],
      );
      const result = await this.pool.query<{ analysis_id: string; token: string; created_at: Date | string }>(
        `SELECT analysis_id, token, created_at
         FROM analysis_shares WHERE analysis_id = $1`,
        [analysisId],
      );
      const row = result.rows[0];
      if (!row) throw new Error('Share insert did not return a row.');
      return {
        analysisId: row.analysis_id,
        token: row.token,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString(),
      };
    });
  }

  findByAnalysisId(analysisId: string): Promise<AnalysisShareRecord | null> {
    return withDatabaseError('analysis_share_find_by_analysis', async () => {
      const result = await this.pool.query<{
        analysis_id: string;
        token: string;
        created_at: Date | string;
      }>(
        `SELECT analysis_id, token, created_at
         FROM analysis_shares WHERE analysis_id = $1`,
        [analysisId],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        analysisId: row.analysis_id,
        token: row.token,
        createdAt: row.created_at instanceof Date
          ? row.created_at.toISOString()
          : new Date(row.created_at).toISOString(),
      };
    });
  }

  revoke(analysisId: string): Promise<void> {
    return withDatabaseError('analysis_share_revoke', async () => {
      await this.pool.query('DELETE FROM analysis_shares WHERE analysis_id = $1', [analysisId]);
    });
  }

  findByToken(token: string): Promise<AnalysisRecord | null> {
    return withDatabaseError('analysis_share_lookup', async () => {
      const result = await this.pool.query<AnalysisRecordRow>(
        `SELECT a.id, a.user_id, a.codeforces_username, a.selection, a.status, a.full_content, a.error_code,
          a.started_at, a.completed_at, a.created_at
         FROM analysis_shares s
         JOIN analyses a ON a.id = s.analysis_id
         WHERE s.token = $1 AND a.status = 'completed'`,
        [token],
      );
      return result.rows[0] ? toAnalysisRecord(result.rows[0]) : null;
    });
  }
}
