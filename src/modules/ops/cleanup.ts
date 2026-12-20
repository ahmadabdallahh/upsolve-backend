import type { Pool, PoolClient } from 'pg';

export interface CleanupCounts {
  verifications: number;
  sessions: number;
  analyses: number;
  geminiUsage: number;
  geminiUserDailyUsage: number;
  mailOutbox: number;
  authEvents: number;
  adminAuditEvents: number;
  twoFactorChallenges: number;
  trainingPlans: number;
  trainingDigests: number;
  unverifiedUsers: number;
}

const CLEANUP_BATCH_SIZE = 1_000;
const CLEANUP_MAX_BATCHES = 10;
const AUTH_EVENTS_RETENTION_DAYS = 90;
const ADMIN_AUDIT_RETENTION_DAYS = 365;
const TRAINING_HISTORY_RETENTION_DAYS = 180;
const TRAINING_DIGEST_RETENTION_DAYS = 30;
const UNVERIFIED_ACCOUNT_TTL_HOURS = 48;
export const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1_000;
let lastCleanupRunAt: number | undefined;

async function deleteInBatches(
  client: PoolClient,
  text: string,
  values: unknown[],
): Promise<number> {
  let total = 0;
  for (let batch = 0; batch < CLEANUP_MAX_BATCHES; batch += 1) {
    const result = await client.query(text, values);
    const deleted = result.rowCount ?? 0;
    total += deleted;
    if (deleted < CLEANUP_BATCH_SIZE) break;
  }
  return total;
}

export async function runCleanup(
  pool: Pool,
  retentionDays = 30,
  now: () => Date = () => new Date(),
): Promise<CleanupCounts> {
  const current = now();
  const analysisCutoff = new Date(current.getTime() - retentionDays * 24 * 60 * 60 * 1_000);
  const trainingCutoff = new Date(
    current.getTime() - TRAINING_HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
  );
  const unverifiedCutoff = new Date(
    current.getTime() - UNVERIFIED_ACCOUNT_TTL_HOURS * 60 * 60 * 1_000,
  );
  const trainingDigestCutoff = new Date(
    current.getTime() - TRAINING_DIGEST_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
  );
  const mailOutboxCutoff = analysisCutoff;
  const authEventsCutoff = new Date(
    current.getTime() - AUTH_EVENTS_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
  );
  const adminAuditCutoff = new Date(
    current.getTime() - ADMIN_AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
  );
  const client = await pool.connect();
  try {
    // Each DELETE is its own auto-committed statement so large cleanups release locks per chunk.
    const verifications = await deleteInBatches(
      client,
      `DELETE FROM email_verifications
       WHERE id IN (
         SELECT id
         FROM email_verifications
         WHERE expires_at < $1
         ORDER BY expires_at
         LIMIT $2
       )`,
      [current, CLEANUP_BATCH_SIZE],
    );
    const sessions = await deleteInBatches(
      client,
      `DELETE FROM session
       WHERE sid IN (
         SELECT sid
         FROM session
         WHERE expire < $1
         ORDER BY expire
         LIMIT $2
       )`,
      [current, CLEANUP_BATCH_SIZE],
    );
    const analyses = await deleteInBatches(
      client,
      `DELETE FROM analyses
       WHERE id IN (
         SELECT id
         FROM analyses
         WHERE status IN ('completed', 'failed', 'cancelled')
           AND COALESCE(completed_at, created_at) < $1
         ORDER BY created_at
         LIMIT $2
       )`,
      [analysisCutoff, CLEANUP_BATCH_SIZE],
    );
    const geminiUsage = await deleteInBatches(
      client,
      `DELETE FROM gemini_daily_usage
       WHERE day IN (
         SELECT day
         FROM gemini_daily_usage
         WHERE updated_at < $1
         ORDER BY updated_at
         LIMIT $2
       )`,
      [analysisCutoff, CLEANUP_BATCH_SIZE],
    );
    const geminiUserDailyUsage = await deleteInBatches(
      client,
      `DELETE FROM gemini_user_daily_usage
       WHERE (user_id, day) IN (
         SELECT user_id, day
         FROM gemini_user_daily_usage
         WHERE updated_at < $1
         ORDER BY updated_at
         LIMIT $2
       )`,
      [analysisCutoff, CLEANUP_BATCH_SIZE],
    );
    const mailOutbox = await deleteInBatches(
      client,
      `DELETE FROM mail_outbox
       WHERE id IN (
         SELECT id
         FROM mail_outbox
         WHERE status IN ('sent', 'failed')
           AND COALESCE(sent_at, created_at) < $1
         ORDER BY created_at
         LIMIT $2
       )`,
      [mailOutboxCutoff, CLEANUP_BATCH_SIZE],
    );
    const authEvents = await deleteInBatches(
      client,
      `DELETE FROM auth_events
       WHERE id IN (
         SELECT id
         FROM auth_events
         WHERE created_at < $1
         ORDER BY created_at
         LIMIT $2
       )`,
      [authEventsCutoff, CLEANUP_BATCH_SIZE],
    );
    const adminAuditEvents = await deleteInBatches(
      client,
      `DELETE FROM admin_audit_events
       WHERE id IN (
         SELECT id
         FROM admin_audit_events
         WHERE created_at < $1
         ORDER BY created_at
         LIMIT $2
       )`,
      [adminAuditCutoff, CLEANUP_BATCH_SIZE],
    );
    const twoFactorChallenges = await deleteInBatches(
      client,
      `DELETE FROM two_factor_challenges
       WHERE jti IN (
         SELECT jti
         FROM two_factor_challenges
         WHERE expires_at < $1
           OR (consumed_at IS NOT NULL AND consumed_at < $2)
         ORDER BY expires_at
         LIMIT $3
       )`,
      [current, analysisCutoff, CLEANUP_BATCH_SIZE],
    );
    const trainingPlans = await deleteInBatches(
      client,
      `DELETE FROM training_plans
       WHERE id IN (
         SELECT id
         FROM training_plans
         WHERE status = 'archived'
           AND COALESCE(archived_at, created_at) < $1
         ORDER BY archived_at
         LIMIT $2
       )`,
      [trainingCutoff, CLEANUP_BATCH_SIZE],
    );
    const trainingDigests = await deleteInBatches(
      client,
      `DELETE FROM training_weekly_digests
       WHERE ctid IN (
         SELECT ctid
         FROM training_weekly_digests
         WHERE sent_at < $1
         ORDER BY sent_at
         LIMIT $2
       )`,
      [trainingDigestCutoff, CLEANUP_BATCH_SIZE],
    );
    const unverifiedUsers = await deleteInBatches(
      client,
      `DELETE FROM users
       WHERE id IN (
         SELECT id
         FROM users
         WHERE is_verified = false
           AND created_at < $1
         ORDER BY created_at
         LIMIT $2
       )`,
      [unverifiedCutoff, CLEANUP_BATCH_SIZE],
    );
    return {
      verifications,
      sessions,
      analyses,
      geminiUsage,
      geminiUserDailyUsage,
      mailOutbox,
      authEvents,
      adminAuditEvents,
      twoFactorChallenges,
      trainingPlans,
      trainingDigests,
      unverifiedUsers,
    };
  } finally {
    client.release();
  }
}

export async function cleanupIfDue(
  pool: Pool,
  now: () => Date = () => new Date(),
): Promise<CleanupCounts | undefined> {
  const current = now();
  if (
    lastCleanupRunAt !== undefined
    && current.getTime() - lastCleanupRunAt < CLEANUP_INTERVAL_MS
  ) {
    return undefined;
  }
  lastCleanupRunAt = current.getTime();
  try {
    return await runCleanup(pool, 30, () => current);
  } catch (error) {
    lastCleanupRunAt = undefined;
    throw error;
  }
}

export function resetCleanupScheduleForTests(): void {
  lastCleanupRunAt = undefined;
}
