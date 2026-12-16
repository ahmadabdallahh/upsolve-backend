import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';

export interface CleanupCounts {
  verifications: number;
  sessions: number;
  analyses: number;
  geminiUsage: number;
}

export async function runCleanup(
  pool: Pool,
  retentionDays = 30,
  now: () => Date = () => new Date(),
): Promise<CleanupCounts> {
  const current = now();
  const analysisCutoff = new Date(current.getTime() - retentionDays * 24 * 60 * 60 * 1_000);
  return inTransaction(pool, async (client) => {
    const verifications = await client.query(
      'DELETE FROM email_verifications WHERE expires_at < $1',
      [current],
    );
    const sessions = await client.query('DELETE FROM session WHERE expire < $1', [current]);
    const analyses = await client.query(
      `DELETE FROM analyses
       WHERE status IN ('completed', 'failed', 'cancelled') AND created_at < $1`,
      [analysisCutoff],
    );
    const geminiUsage = await client.query(
      'DELETE FROM gemini_daily_usage WHERE updated_at < $1',
      [analysisCutoff],
    );
    return {
      verifications: verifications.rowCount ?? 0,
      sessions: sessions.rowCount ?? 0,
      analyses: analyses.rowCount ?? 0,
      geminiUsage: geminiUsage.rowCount ?? 0,
    };
  });
}
