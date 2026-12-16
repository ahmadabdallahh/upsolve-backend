import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';

export interface CleanupCounts {
  verifications: number;
  sessions: number;
  analyses: number;
}

export async function runCleanup(
  pool: Pool,
  retentionDays = 30,
  now: () => Date = () => new Date(),
): Promise<CleanupCounts> {
  const cutoff = new Date(now().getTime() - retentionDays * 24 * 60 * 60 * 1_000);
  return inTransaction(pool, async (client) => {
    const verifications = await client.query(
      'DELETE FROM email_verifications WHERE expires_at < $1',
      [cutoff],
    );
    const sessions = await client.query('DELETE FROM session WHERE expire < $1', [cutoff]);
    const analyses = await client.query(
      `DELETE FROM analyses
       WHERE status IN ('completed', 'failed', 'cancelled') AND created_at < $1`,
      [cutoff],
    );
    return {
      verifications: verifications.rowCount ?? 0,
      sessions: sessions.rowCount ?? 0,
      analyses: analyses.rowCount ?? 0,
    };
  });
}
