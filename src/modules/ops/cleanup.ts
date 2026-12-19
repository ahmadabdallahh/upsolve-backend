import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';

export interface CleanupCounts {
  verifications: number;
  sessions: number;
  analyses: number;
  geminiUsage: number;
  mailOutbox: number;
  authEvents: number;
  twoFactorChallenges: number;
}

const CLEANUP_BATCH_SIZE = 1_000;
const CLEANUP_MAX_BATCHES = 10;
const AUTH_EVENTS_RETENTION_DAYS = 90;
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
  const mailOutboxCutoff = analysisCutoff;
  const authEventsCutoff = new Date(
    current.getTime() - AUTH_EVENTS_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
  );
  return inTransaction(pool, async (client) => {
    const verifications = await client.query(
      'DELETE FROM email_verifications WHERE expires_at < $1',
      [current],
    );
    const sessions = await client.query('DELETE FROM session WHERE expire < $1', [current]);
    const analyses = await client.query(
      `DELETE FROM analyses
       WHERE status IN ('completed', 'failed', 'cancelled')
         AND COALESCE(completed_at, created_at) < $1`,
      [analysisCutoff],
    );
    const geminiUsage = await client.query(
      'DELETE FROM gemini_daily_usage WHERE updated_at < $1',
      [analysisCutoff],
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
    return {
      verifications: verifications.rowCount ?? 0,
      sessions: sessions.rowCount ?? 0,
      analyses: analyses.rowCount ?? 0,
      geminiUsage: geminiUsage.rowCount ?? 0,
      mailOutbox,
      authEvents,
      twoFactorChallenges,
    };
  });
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
