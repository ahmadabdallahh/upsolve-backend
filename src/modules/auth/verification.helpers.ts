import type { PoolClient } from 'pg';
import type { VerificationPurpose } from './auth-crypto';

export interface VerificationAttemptRow {
  id: string;
  attempts: number;
}

export async function hasRecentVerification(
  client: PoolClient,
  userId: string,
  purpose: VerificationPurpose,
  includeConsumed: boolean,
): Promise<boolean> {
  const consumedFilter = includeConsumed ? '' : 'AND consumed_at IS NULL';
  const result = await client.query(
    `SELECT 1 FROM email_verifications
     WHERE user_id = $1 AND purpose = $2 ${consumedFilter}
       AND created_at > now() - interval '60 seconds'
     LIMIT 1`,
    [userId, purpose],
  );
  return Boolean(result.rows[0]);
}

export function consumePendingVerifications(
  client: PoolClient,
  userId: string,
  purpose: VerificationPurpose,
): Promise<unknown> {
  return client.query(
    `UPDATE email_verifications SET consumed_at = now()
     WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`,
    [userId, purpose],
  );
}

export function consumeVerification(client: PoolClient, id: string): Promise<unknown> {
  return client.query('UPDATE email_verifications SET consumed_at = now() WHERE id = $1', [id]);
}

export function recordVerificationFailure(
  client: PoolClient,
  record: VerificationAttemptRow,
): Promise<unknown> {
  return client.query(
    `UPDATE email_verifications
     SET attempts = attempts + 1,
         consumed_at = CASE WHEN attempts + 1 >= 5 THEN now() ELSE consumed_at END
     WHERE id = $1`,
    [record.id],
  );
}

export function isVerificationUsable(record: { attempts: number; expires_at: Date | string }): boolean {
  return record.attempts < 5 && new Date(record.expires_at).getTime() > Date.now();
}
