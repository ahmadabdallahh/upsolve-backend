import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import type { AnalysisRecord } from '../analysis/analysis.types';
import { toAnalysisRecord } from '../analysis/analysis.mapper';
import type { AnalysisRecordRow } from '../analysis/analysis.mapper';
import type {
  TrainingItemOrigin,
  TrainingPlan,
  TrainingPlanItem,
} from '../training/training.types';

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
  listTrainingPlans?(userId: string): Promise<TrainingPlan[]>;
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
             AND (date_trunc('milliseconds', created_at AT TIME ZONE 'UTC'), id)
             < (date_trunc('milliseconds', $3::timestamptz AT TIME ZONE 'UTC'), $4::uuid)
           ORDER BY date_trunc('milliseconds', created_at AT TIME ZONE 'UTC') DESC, id DESC
           LIMIT $2`,
          [userId, limit, cursor.createdAt, cursor.id],
        )
        : await this.pool.query<AnalysisRecordRow>(
          `SELECT ${EXPORT_ANALYSIS_COLUMNS}
           FROM analyses
           WHERE user_id = $1
           ORDER BY date_trunc('milliseconds', created_at AT TIME ZONE 'UTC') DESC, id DESC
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

  async listTrainingPlans(userId: string): Promise<TrainingPlan[]> {
    return withDatabaseError('user_export_training', async () => {
      const plansResult = await this.pool.query<{
        id: string;
        user_id: string;
        analysis_id: string | null;
        handle: string;
        status: TrainingPlan['status'];
        week_start: string;
        summary: string;
        created_at: Date | string;
        archived_at: Date | string | null;
        last_synced_at: Date | string | null;
      }>(
        `SELECT id, user_id, analysis_id, handle, status, week_start::text AS week_start,
           summary, created_at, archived_at, last_synced_at
         FROM training_plans
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC`,
        [userId],
      );
      const itemsResult = await this.pool.query<{
        id: string;
        plan_id: string;
        problem_identity: string;
        contest_id: number;
        problem_index: string;
        title: string;
        rating: number | string | null;
        tags: string[];
        reason: string;
        origin: TrainingItemOrigin;
        status: TrainingPlanItem['status'];
        completed_at: Date | string | null;
        skipped_at: Date | string | null;
        created_at: Date | string;
      }>(
        `SELECT tpi.id, tpi.plan_id, tpi.problem_identity, tpi.contest_id, tpi.problem_index,
           tpi.title, tpi.rating, tpi.tags, tpi.reason, tpi.origin, tpi.status,
           tpi.completed_at, tpi.skipped_at, tpi.created_at
         FROM training_plan_items tpi
         JOIN training_plans tp ON tp.id = tpi.plan_id
         WHERE tp.user_id = $1
         ORDER BY tpi.position, tpi.id`,
        [userId],
      );
      const itemsByPlan = new Map<string, TrainingPlanItem[]>();
      for (const row of itemsResult.rows) {
        const item: TrainingPlanItem = {
          id: row.id,
          planId: row.plan_id,
          problemIdentity: row.problem_identity,
          contestId: row.contest_id,
          problemIndex: row.problem_index,
          title: row.title,
          rating: row.rating === null ? null : Number(row.rating),
          tags: row.tags,
          reason: row.reason,
          origin: row.origin ?? 'weak_tag',
          status: row.status,
          completedAt: isoOrNull(row.completed_at),
          skippedAt: isoOrNull(row.skipped_at),
          createdAt: isoString(row.created_at),
        };
        const list = itemsByPlan.get(row.plan_id) ?? [];
        list.push(item);
        itemsByPlan.set(row.plan_id, list);
      }
      return plansResult.rows.map((row) => ({
        id: row.id,
        userId: row.user_id,
        analysisId: row.analysis_id,
        handle: row.handle,
        status: row.status,
        weekStart: row.week_start,
        summary: row.summary,
        createdAt: isoString(row.created_at),
        archivedAt: isoOrNull(row.archived_at),
        lastSyncedAt: isoOrNull(row.last_synced_at),
        items: itemsByPlan.get(row.id) ?? [],
      }));
    });
  }
}

function isoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function isoOrNull(value: Date | string | null): string | null {
  return value === null ? null : isoString(value);
}
