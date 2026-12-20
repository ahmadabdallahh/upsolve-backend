import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import { createUnsubscribeToken } from '../users/unsubscribe.token';
import { weekStartUtc } from './training.service';

interface DigestCandidateRow {
  user_id: string;
  email: string;
  week_start: string | null;
  summary: string | null;
  total_items: number;
  pending_items: number;
}

export interface WeeklyDigestLinks {
  trainingUrl: string;
  reportUrl: string;
  unsubscribeUrl: string;
  oneClickUnsubscribeUrl?: string;
}

export interface WeeklyDigestConfig {
  hmacSecret: string;
  frontendUrl: string;
  batchSize?: number;
  maxUsers?: number;
  intervalMs?: number;
}

export const WEEKLY_DIGEST_BATCH_SIZE = 500;
export const WEEKLY_DIGEST_MAX_USERS_PER_RUN = 2_000;
export const WEEKLY_DIGEST_INTERVAL_MS = 24 * 60 * 60 * 1_000;
export const WEEKLY_DIGEST_NEW_USER_DAYS = 30;
let lastDigestRunAt: number | undefined;
let nextDigestCursor: string | null = null;

export interface WeeklyDigestMessage {
  to: string;
  subject: string;
  text: string;
  headers?: Record<string, string>;
}

export function buildWeeklyDigestMessage(
  email: string,
  input: {
    weekStart: string | null;
    summary: string | null;
    totalItems: number;
    pendingItems: number;
    currentWeekStart: string;
    frontendUrl?: string;
  },
  links?: WeeklyDigestLinks,
): WeeklyDigestMessage {
  const baseUrl = (input.frontendUrl ?? process.env.FRONTEND_URL ?? 'http://localhost:3001')
    .replace(/\/+$/, '');
  const resolvedLinks = links ?? {
    trainingUrl: `${baseUrl}/training`,
    reportUrl: `${baseUrl}/dashboard`,
    unsubscribeUrl: `${baseUrl}/settings`,
  };
  const reanalysisUrl = `${resolvedLinks.reportUrl.replace(/#.*$/, '')}#new-analysis-heading`;
  const progress = input.weekStart
    ? `Week of ${input.weekStart}: ${input.summary ?? 'Weekly training plan.'} `
      + `${Math.max(0, input.totalItems - input.pendingItems)}/${input.totalItems} items done, `
      + `${input.pendingItems} pending.`
    : 'You have no active training plan for this week.';
  const prompt = input.weekStart === null || input.weekStart < input.currentWeekStart
    ? ` Your plan week has ended; run a new analysis, then compare the new report with last week: ${reanalysisUrl}`
    : ` Keep going and mark items done as you solve them. When the week ends, re-analyze and compare with last week: ${reanalysisUrl}`;
  return {
    to: email,
    subject: 'Your UpSolve weekly training digest',
    text: `${progress}${prompt}\n\n`
      + `Training plan: ${resolvedLinks.trainingUrl}\n`
      + `Your report: ${resolvedLinks.reportUrl}\n`
      + `Unsubscribe from weekly digests: ${resolvedLinks.unsubscribeUrl}`,
    ...(resolvedLinks.oneClickUnsubscribeUrl
      ? {
        headers: {
          'List-Unsubscribe': `<${resolvedLinks.oneClickUnsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }
      : {}),
  };
}

export async function enqueueWeeklyTrainingDigests(
  pool: Pool,
  config: WeeklyDigestConfig,
  now: () => Date = () => new Date(),
): Promise<number> {
  const current = now();
  const currentWeekStart = weekStartUtc(current);
  const recentCutoff = new Date(
    current.getTime() - WEEKLY_DIGEST_NEW_USER_DAYS * 24 * 60 * 60 * 1_000,
  );
  const frontendUrl = config.frontendUrl.replace(/\/+$/, '');
  const batchSize = Math.max(1, config.batchSize ?? WEEKLY_DIGEST_BATCH_SIZE);
  const maxUsers = Math.max(1, config.maxUsers ?? WEEKLY_DIGEST_MAX_USERS_PER_RUN);
  return withDatabaseError('training_weekly_digest', async () => {
    let enqueued = 0;
    let cursor: string | null = nextDigestCursor;
    let scanned = 0;
    for (;;) {
      const remaining = maxUsers - scanned;
      if (remaining <= 0) break;
      const limit = Math.min(batchSize, remaining);
      const candidates: { rows: DigestCandidateRow[] } = await pool.query<DigestCandidateRow>(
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
           AND LOWER(COALESCE(up.notifications->>'weeklySummary', 'true'))
             NOT IN ('false', '0', 'off', 'no')
           AND (tp.id IS NOT NULL OR u.created_at >= $3)
           AND ($1::uuid IS NULL OR u.id > $1::uuid)
         GROUP BY u.id, u.email, tp.id, tp.week_start, tp.summary
         ORDER BY u.id
         LIMIT $2`,
        [cursor, limit, recentCutoff],
      );
      if (candidates.rows.length === 0) {
        cursor = null;
        break;
      }
      for (const row of candidates.rows) {
        const token = createUnsubscribeToken(config.hmacSecret, row.user_id, current);
        const message = buildWeeklyDigestMessage(row.email, {
          weekStart: row.week_start,
          summary: row.summary,
          totalItems: Number(row.total_items),
          pendingItems: Number(row.pending_items),
          currentWeekStart,
          frontendUrl,
        }, {
          trainingUrl: `${frontendUrl}/training`,
          reportUrl: `${frontendUrl}/dashboard`,
          unsubscribeUrl: `${frontendUrl}/unsubscribe#token=${encodeURIComponent(token)}`,
          oneClickUnsubscribeUrl:
            `${frontendUrl}/api/v1/preferences/unsubscribe/one-click?token=${encodeURIComponent(token)}`,
        });
        const inserted = await pool.query(
          `WITH marker AS (
             INSERT INTO training_weekly_digests (user_id, week_start)
             VALUES ($1, $2::date)
             ON CONFLICT (user_id, week_start) DO NOTHING
             RETURNING user_id
           )
           INSERT INTO mail_outbox (recipient, subject, body, headers)
           SELECT $3, $4, $5, $6::jsonb FROM marker
           RETURNING id`,
          [
            row.user_id,
            currentWeekStart,
            message.to,
            message.subject,
            message.text,
            message.headers ? JSON.stringify(message.headers) : null,
          ],
        );
        enqueued += inserted.rowCount ?? 0;
      }
      scanned += candidates.rows.length;
      cursor = candidates.rows[candidates.rows.length - 1]!.user_id;
      if (candidates.rows.length < limit) {
        cursor = null;
        break;
      }
    }
    nextDigestCursor = cursor;
    return enqueued;
  });
}

/**
 * Cron/server-safe wrapper: avoids re-scanning every user each hour. Dedupe still
 * happens per user/week via training_weekly_digests; this only bounds scan frequency.
 */
export async function enqueueWeeklyTrainingDigestsIfDue(
  pool: Pool,
  config: WeeklyDigestConfig,
  now: () => Date = () => new Date(),
): Promise<number | undefined> {
  const current = now();
  const intervalMs = config.intervalMs ?? WEEKLY_DIGEST_INTERVAL_MS;
  if (lastDigestRunAt !== undefined && current.getTime() - lastDigestRunAt < intervalMs) {
    return undefined;
  }
  lastDigestRunAt = current.getTime();
  try {
    return await enqueueWeeklyTrainingDigests(pool, config, () => current);
  } catch (error) {
    lastDigestRunAt = undefined;
    throw error;
  }
}

export function resetWeeklyDigestScheduleForTests(): void {
  lastDigestRunAt = undefined;
  nextDigestCursor = null;
}
