import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import { HttpError, NotFoundError } from '../../utils/application-error';
import { toIsoString } from '../analysis/analysis.mapper';
import type {
  CreateTrainingPlanInput,
  CreateTrainingPlanOptions,
  SyncedTrainingItem,
  TrainingHistoryEntry,
  TrainingGenerationJob,
  TrainingPlan,
  TrainingPlanItem,
  TrainingItemOrigin,
  TrainingPlanStatus,
  TrainingRepository,
  TrainingSourceAnalysis,
} from './training.types';

interface PlanRow {
  id: string;
  user_id: string;
  analysis_id: string | null;
  handle: string;
  status: TrainingPlanStatus;
  week_start: string;
  summary: string;
  created_at: Date | string;
  archived_at: Date | string | null;
  last_synced_at: Date | string | null;
}

interface ItemRow {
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
}

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

const PLAN_COLUMNS = `id, user_id, analysis_id, handle, status, week_start::text AS week_start,
  summary, created_at, archived_at, last_synced_at`;
const ITEM_COLUMNS = `id, plan_id, problem_identity, contest_id, problem_index, title, rating,
  tags, reason, origin, status, completed_at, skipped_at, created_at`;

function toPlanItem(row: ItemRow): TrainingPlanItem {
  return {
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
    completedAt: toIsoString(row.completed_at),
    skippedAt: toIsoString(row.skipped_at),
    createdAt: toIsoString(row.created_at),
  };
}

function toPlan(row: PlanRow, items: TrainingPlanItem[]): TrainingPlan {
  return {
    id: row.id,
    userId: row.user_id,
    analysisId: row.analysis_id,
    handle: row.handle,
    status: row.status,
    weekStart: row.week_start,
    summary: row.summary,
    createdAt: toIsoString(row.created_at),
    archivedAt: toIsoString(row.archived_at),
    lastSyncedAt: toIsoString(row.last_synced_at),
    items,
  };
}

async function selectActivePlan(db: Queryable, userId: string): Promise<TrainingPlan | null> {
  const planResult = await db.query<PlanRow>(
    `SELECT ${PLAN_COLUMNS}
     FROM training_plans
     WHERE user_id = $1 AND status = 'active'
     LIMIT 1`,
    [userId],
  );
  const planRow = planResult.rows[0];
  if (!planRow) return null;
  const itemsResult = await db.query<ItemRow>(
    `SELECT ${ITEM_COLUMNS}
     FROM training_plan_items
     WHERE plan_id = $1
     ORDER BY position, id`,
    [planRow.id],
  );
  return toPlan(planRow, itemsResult.rows.map(toPlanItem));
}

export class PostgresTrainingRepository implements TrainingRepository {
  constructor(private readonly pool: Pool) {}

  findActivePlan(userId: string): Promise<TrainingPlan | null> {
    return withDatabaseError('training_plan_find_active', () => selectActivePlan(this.pool, userId));
  }

  createActivePlan(
    input: CreateTrainingPlanInput,
    options: CreateTrainingPlanOptions = {},
  ): Promise<TrainingPlan> {
    return withDatabaseError('training_plan_create', async () => {
      try {
        return await inTransaction(this.pool, async (client) => {
          const lockedUser = await client.query<{ id: string }>(
            'SELECT id FROM users WHERE id = $1 FOR UPDATE',
            [input.userId],
          );
          if (lockedUser.rowCount === 0) throw new NotFoundError();
          if (options.onlyIfNewer && input.analysisId) {
            const recency = await client.query<{
              id: string;
              analysis_id: string | null;
              skip: boolean;
            }>(
              `SELECT tp.id, tp.analysis_id,
                 (CASE
                   WHEN $3::boolean AND tp.analysis_id = $2::uuid THEN false
                   ELSE (tp.analysis_id = $2::uuid OR (
                     active_a.completed_at IS NOT NULL
                     AND incoming_a.completed_at IS NOT NULL
                     AND active_a.completed_at >= incoming_a.completed_at
                   ))
                 END) AS skip
               FROM training_plans tp
               LEFT JOIN analyses active_a ON active_a.id = tp.analysis_id
               JOIN analyses incoming_a ON incoming_a.id = $2::uuid
               WHERE tp.user_id = $1 AND tp.status = 'active'
               FOR UPDATE OF tp`,
              [input.userId, input.analysisId, options.allowSameAnalysis === true],
            );
            if (recency.rows[0]?.skip) {
              const current = await selectActivePlan(client, input.userId);
              if (current) return current;
            }
          }
          const previousItems = await client.query<{
            problem_identity: string;
            status: 'done' | 'skipped' | 'pending';
            completed_at: Date | string | null;
            skipped_at: Date | string | null;
          }>(
            `SELECT tpi.problem_identity, tpi.status, tpi.completed_at, tpi.skipped_at
             FROM training_plan_items tpi
             JOIN training_plans tp ON tp.id = tpi.plan_id
             WHERE tp.user_id = $1 AND tp.status = 'active'
               AND tpi.status IN ('done', 'skipped', 'pending')`,
            [input.userId],
          );
          const carried = new Map(previousItems.rows.map((row) => [row.problem_identity, row]));
          await client.query(
            `UPDATE training_plans
             SET status = 'archived', archived_at = NOW()
             WHERE user_id = $1 AND status = 'active'`,
            [input.userId],
          );
          const insertedPlan = await client.query<PlanRow>(
            `INSERT INTO training_plans (user_id, analysis_id, handle, status, week_start, summary)
             VALUES ($1, $2, $3, 'active', $4::date, $5)
             RETURNING ${PLAN_COLUMNS}`,
            [
              input.userId,
              input.analysisId,
              input.handle,
              input.weekStart,
              input.summary,
            ],
          );
          const planRow = insertedPlan.rows[0];
          if (!planRow) throw new Error('training_plan_insert_returned_no_row');
          const items: TrainingPlanItem[] = [];
          for (const [position, item] of input.items.entries()) {
            const previous = carried.get(item.problemIdentity);
            const insertedItem = await client.query<ItemRow>(
              `INSERT INTO training_plan_items
                (plan_id, position, problem_identity, contest_id, problem_index, title, rating, tags, reason,
                 origin, status, completed_at, skipped_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
               RETURNING ${ITEM_COLUMNS}`,
              [
                planRow.id,
                position,
                item.problemIdentity,
                item.contestId,
                item.problemIndex,
                item.title,
                item.rating,
                item.tags,
                item.reason,
                item.origin ?? 'weak_tag',
                previous?.status ?? 'pending',
                previous?.completed_at ?? null,
                previous?.skipped_at ?? null,
              ],
            );
            if (insertedItem.rows[0]) items.push(toPlanItem(insertedItem.rows[0]));
          }
          return toPlan(planRow, items);
        });
      } catch (error) {
        if (isForeignKeyViolation(error)) {
          throw new HttpError(
            422,
            'TRAINING_ANALYSIS_REQUIRED',
            'Complete an analysis before generating a training plan.',
          );
        }
        throw error;
      }
    });
  }

  updateItemStatus(
    userId: string,
    itemId: string,
    status: 'done' | 'skipped' | 'pending',
  ): Promise<TrainingPlan | null> {
    return withDatabaseError('training_plan_update_item', () => inTransaction(
      this.pool,
      async (client) => {
        await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
        const updated = await client.query(
          `UPDATE training_plan_items AS t
           SET status = $3,
             completed_at = CASE
               WHEN $3 = 'done' THEN COALESCE(t.completed_at, NOW())
               ELSE t.completed_at
             END,
             skipped_at = CASE
               WHEN $3 = 'skipped' THEN COALESCE(CASE WHEN t.status = 'skipped' THEN t.skipped_at END, NOW())
               ELSE NULL
             END
           FROM training_plans AS p
           WHERE t.plan_id = p.id
             AND t.id = $1
             AND p.user_id = $2
             AND p.status = 'active'
           RETURNING t.id`,
          [itemId, userId, status],
        );
        if (updated.rowCount === 0) return null;
        return selectActivePlan(client, userId);
      },
    ));
  }

  markSynced(
    userId: string,
    planId: string,
    completed: SyncedTrainingItem[],
  ): Promise<TrainingPlan | null> {
    return withDatabaseError('training_plan_sync', () => inTransaction(
      this.pool,
      async (client) => {
        const activePlan = await client.query(
          `SELECT id FROM training_plans
           WHERE id = $1 AND user_id = $2 AND status = 'active'
           FOR UPDATE`,
          [planId, userId],
        );
        if (activePlan.rowCount === 0) return null;
        if (completed.length > 0) {
          await client.query(
            `UPDATE training_plan_items AS t
             SET status = 'done',
               completed_at = COALESCE(t.completed_at, to_timestamp(c.completed_at_seconds)),
               skipped_at = NULL
             FROM unnest($2::text[], $3::double precision[]) AS c(problem_identity, completed_at_seconds)
             WHERE t.plan_id = $1
               AND t.status = 'pending'
               AND t.problem_identity = c.problem_identity`,
            [
              planId,
              completed.map((item) => item.problemIdentity),
              completed.map((item) => item.completedAtSeconds),
            ],
          );
        }
        await client.query(
          `UPDATE training_plans
           SET last_synced_at = NOW()
           WHERE id = $1 AND user_id = $2 AND status = 'active'`,
          [planId, userId],
        );
        return selectActivePlan(client, userId);
      },
    ));
  }

  listHistory(userId: string, limit: number): Promise<TrainingHistoryEntry[]> {
    return withDatabaseError('training_plan_history', async () => {
      const result = await this.pool.query<{
        id: string;
        week_start: string;
        created_at: Date | string;
        archived_at: Date | string | null;
        total_items: number;
        done_items: number;
      }>(
        `SELECT tp.id,
          tp.week_start::text AS week_start,
          tp.created_at,
          tp.archived_at,
          COUNT(tpi.id)::int AS total_items,
          COUNT(tpi.id) FILTER (WHERE tpi.status = 'done')::int AS done_items
         FROM training_plans tp
         LEFT JOIN training_plan_items tpi ON tpi.plan_id = tp.id
         WHERE tp.user_id = $1 AND tp.status = 'archived'
         GROUP BY tp.id, tp.week_start, tp.created_at, tp.archived_at
         ORDER BY tp.week_start DESC, tp.created_at DESC
         LIMIT $2`,
        [userId, limit],
      );
      return result.rows.map((row) => ({
        id: row.id,
        weekStart: row.week_start,
        createdAt: toIsoString(row.created_at),
        archivedAt: toIsoString(row.archived_at),
        totalItems: Number(row.total_items),
        doneItems: Number(row.done_items),
      }));
    });
  }

  listCompletedWeeks(userId: string): Promise<string[]> {
    return withDatabaseError('training_plan_completed_weeks', async () => {
      const result = await this.pool.query<{ week_start: string }>(
        `SELECT DISTINCT to_char(date_trunc('week', tpi.completed_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS week_start
         FROM training_plans tp
         JOIN training_plan_items tpi ON tpi.plan_id = tp.id AND tpi.status = 'done'
         WHERE tp.user_id = $1 AND tpi.completed_at IS NOT NULL
           AND tpi.completed_at >= date_trunc('week', NOW() AT TIME ZONE 'UTC') - interval '104 weeks'
         ORDER BY week_start DESC`,
        [userId],
      );
      return result.rows.map((row) => row.week_start);
    });
  }

  findCompletedAnalysis(
    userId: string,
    analysisId?: string,
    handle?: string,
  ): Promise<TrainingSourceAnalysis | null> {
    return withDatabaseError('training_plan_source_analysis', async () => {
      const result = await this.pool.query<{
        id: string;
        codeforces_username: string;
        full_content: unknown;
      }>(
        `SELECT id, codeforces_username, full_content
         FROM analyses
         WHERE user_id = $1
           AND status = 'completed'
           AND ($2::uuid IS NULL OR id = $2::uuid)
           AND ($3::text IS NULL OR lower(codeforces_username) = lower($3::text))
         ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
         LIMIT 1`,
        [userId, analysisId ?? null, handle ?? null],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        id: row.id,
        codeforcesUsername: row.codeforces_username,
        fullContent: row.full_content,
      };
    });
  }

  findSavedHandle(userId: string): Promise<string | null> {
    return withDatabaseError('training_plan_saved_handle', async () => {
      const result = await this.pool.query<{ codeforces_handle: string | null }>(
        'SELECT codeforces_handle FROM users WHERE id = $1',
        [userId],
      );
      return result.rows[0]?.codeforces_handle ?? null;
    });
  }

  archiveStalePlan(userId: string, currentWeekStart: string): Promise<boolean> {
    return withDatabaseError('training_plan_archive_stale', async () => {
      const result = await this.pool.query(
        `UPDATE training_plans
         SET status = 'archived', archived_at = NOW()
         WHERE user_id = $1 AND status = 'active' AND week_start < $2::date`,
        [userId, currentWeekStart],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  acquireGenerationLease(userId: string, token: string, ttlMs: number): Promise<boolean> {
    return withDatabaseError('training_generation_lease_acquire', async () => {
      const result = await this.pool.query(
        `INSERT INTO training_generation_leases (user_id, token, expires_at, updated_at)
         VALUES ($1, $2::uuid, NOW() + ($3::double precision * interval '1 millisecond'), NOW())
         ON CONFLICT (user_id) DO UPDATE
         SET token = EXCLUDED.token, expires_at = EXCLUDED.expires_at, updated_at = NOW()
         WHERE training_generation_leases.expires_at <= NOW()
         RETURNING user_id`,
        [userId, token, ttlMs],
      );
      return result.rowCount === 1;
    });
  }

  releaseGenerationLease(userId: string, token: string): Promise<void> {
    return withDatabaseError('training_generation_lease_release', async () => {
      await this.pool.query(
        'DELETE FROM training_generation_leases WHERE user_id = $1 AND token = $2::uuid',
        [userId, token],
      );
    });
  }

  enqueueGenerationJob(userId: string, analysisId: string): Promise<void> {
    return withDatabaseError('training_generation_job_enqueue', async () => {
      await this.pool.query(
        `INSERT INTO training_generation_jobs (user_id, analysis_id)
         VALUES ($1, $2)
         ON CONFLICT (user_id, analysis_id) DO UPDATE
         SET next_attempt_at = LEAST(training_generation_jobs.next_attempt_at, NOW())`,
        [userId, analysisId],
      );
    });
  }

  claimDueGenerationJobs(
    limit: number,
    claimToken: string,
    now: Date,
  ): Promise<TrainingGenerationJob[]> {
    return withDatabaseError('training_generation_job_claim', async () => {
      const result = await this.pool.query<{
        user_id: string;
        analysis_id: string;
        attempts: number;
        claim_token: string | null;
      }>(
        `UPDATE training_generation_jobs
         SET claimed_at = NOW(), claim_token = $3::uuid
         WHERE id IN (
           SELECT id
           FROM training_generation_jobs
           WHERE next_attempt_at <= $1
             AND (
               claimed_at IS NULL
               OR claimed_at < NOW() - interval '10 minutes'
             )
           ORDER BY next_attempt_at, created_at
           LIMIT $2
           FOR UPDATE SKIP LOCKED
         )
         RETURNING user_id, analysis_id, attempts, claim_token`,
        [now, limit, claimToken],
      );
      return result.rows.map((row) => ({
        userId: row.user_id,
        analysisId: row.analysis_id,
        attempts: Number(row.attempts),
        claimToken: row.claim_token ?? claimToken,
      }));
    });
  }

  completeGenerationJob(userId: string, analysisId: string, claimToken?: string): Promise<void> {
    return withDatabaseError('training_generation_job_complete', async () => {
      await this.pool.query(
        `DELETE FROM training_generation_jobs
         WHERE user_id = $1 AND analysis_id = $2
           AND (($3::uuid IS NULL AND claim_token IS NULL) OR claim_token = $3::uuid)`,
        [userId, analysisId, claimToken ?? null],
      );
    });
  }

  rescheduleGenerationJob(
    userId: string,
    analysisId: string,
    attempts: number,
    nextAttemptAt: Date,
    claimToken?: string,
  ): Promise<void> {
    return withDatabaseError('training_generation_job_reschedule', async () => {
      await this.pool.query(
        `UPDATE training_generation_jobs
         SET attempts = GREATEST(attempts, $3), next_attempt_at = $4, claimed_at = NULL, claim_token = NULL
         WHERE user_id = $1 AND analysis_id = $2
           AND (($5::uuid IS NULL AND claim_token IS NULL) OR claim_token = $5::uuid)`,
        [userId, analysisId, attempts, nextAttemptAt, claimToken ?? null],
      );
    });
  }
}

function isForeignKeyViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  return (error as { code?: unknown }).code === '23503';
}
