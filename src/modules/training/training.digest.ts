import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import { weekStartUtc } from './training.service';

interface DigestCandidateRow {
  user_id: string;
  email: string;
  week_start: string | null;
  summary: string | null;
  total_items: number;
  pending_items: number;
}

export interface WeeklyDigestMessage {
  to: string;
  subject: string;
  text: string;
}

export function buildWeeklyDigestMessage(
  email: string,
  input: {
    weekStart: string | null;
    summary: string | null;
    totalItems: number;
    pendingItems: number;
    currentWeekStart: string;
  },
): WeeklyDigestMessage {
  const progress = input.weekStart
    ? `Week of ${input.weekStart}: ${input.summary ?? 'Weekly training plan.'} `
      + `${Math.max(0, input.totalItems - input.pendingItems)}/${input.totalItems} items done, `
      + `${input.pendingItems} pending.`
    : 'You have no active training plan for this week.';
  const prompt = input.weekStart === null || input.weekStart < input.currentWeekStart
    ? ' Your plan week has ended; run a new analysis to roll over to a fresh plan and start the next week.'
    : ' Keep going and mark items done as you solve them.';
  return {
    to: email,
    subject: 'Your UpSolve weekly training digest',
    text: `${progress}${prompt}`,
  };
}

export async function enqueueWeeklyTrainingDigests(
  pool: Pool,
  now: () => Date = () => new Date(),
): Promise<number> {
  const current = now();
  const currentWeekStart = weekStartUtc(current);
  return withDatabaseError('training_weekly_digest', async () => {
    const candidates = await pool.query<DigestCandidateRow>(
      `SELECT u.id AS user_id, u.email,
         tp.week_start::text AS week_start,
         tp.summary,
         COUNT(tpi.id) FILTER (WHERE tp.id IS NOT NULL)::int AS total_items,
         COUNT(tpi.id) FILTER (WHERE tpi.status = 'pending')::int AS pending_items
       FROM users u
       LEFT JOIN user_preferences up ON up.user_id = u.id
       LEFT JOIN training_plans tp ON tp.user_id = u.id AND tp.status = 'active'
       LEFT JOIN training_plan_items tpi ON tpi.plan_id = tp.id
       WHERE u.is_verified = true
         AND u.deactivated_at IS NULL
         AND COALESCE((up.notifications->>'weeklySummary')::boolean, true) = true
       GROUP BY u.id, u.email, tp.id, tp.week_start, tp.summary
       ORDER BY u.id`,
    );
    let enqueued = 0;
    for (const row of candidates.rows) {
      const message = buildWeeklyDigestMessage(row.email, {
        weekStart: row.week_start,
        summary: row.summary,
        totalItems: Number(row.total_items),
        pendingItems: Number(row.pending_items),
        currentWeekStart,
      });
      const inserted = await pool.query(
        `WITH marker AS (
           INSERT INTO training_weekly_digests (user_id, week_start)
           VALUES ($1, $2::date)
           ON CONFLICT (user_id, week_start) DO NOTHING
           RETURNING user_id
         )
         INSERT INTO mail_outbox (recipient, subject, body)
         SELECT $3, $4, $5 FROM marker
         RETURNING id`,
        [row.user_id, currentWeekStart, message.to, message.subject, message.text],
      );
      enqueued += inserted.rowCount ?? 0;
    }
    return enqueued;
  });
}
