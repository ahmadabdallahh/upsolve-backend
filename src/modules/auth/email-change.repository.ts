import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { isUniqueViolation, withDatabaseError } from '../../database/with-database-error';
import { safeEqual } from '../../utils/safe-equal';
import type {
  ConfirmedEmailChange,
  EmailChangeRepository,
  IssueEmailChangeInput,
} from '../users/account.types';
import {
  consumePendingVerifications,
  consumeVerification,
  hasRecentVerification,
  recordVerificationFailure,
} from './verification.helpers';

interface EmailChangeRow {
  id: string;
  code_hash: string;
  expires_at: Date | string;
  attempts: number;
}

export class EmailChangeVerificationRepository implements EmailChangeRepository {
  constructor(private readonly pool: Pool) {}

  issueEmailChange(input: IssueEmailChangeInput): Promise<boolean> {
    return withDatabaseError('email_change_issue', () =>
      inTransaction(this.pool, async (client) => {
        const user = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE id = $1 AND is_verified = true FOR UPDATE',
          [input.userId],
        );
        if (!user.rows[0]) return false;
        // Why: include confirmed rows so immediate re-request also honors cooldown.
        if (await hasRecentVerification(client, input.userId, 'email_change', true)) return false;
        await consumePendingVerifications(client, input.userId, 'email_change');
        await client.query(
          'UPDATE users SET pending_email = $2, updated_at = now() WHERE id = $1',
          [input.userId, input.newEmail],
        );
        await client.query(
          `INSERT INTO email_verifications (user_id, code_hash, purpose, expires_at)
           VALUES ($1, $2, 'email_change', $3)`,
          [input.userId, input.codeHash, input.expiresAt],
        );
        return true;
      }));
  }

  confirmEmailChange(
    userId: string,
    codeHash: string,
  ): Promise<ConfirmedEmailChange | 'email_in_use' | null> {
    return withDatabaseError('email_change_confirm', async () => {
      try {
        return await inTransaction(this.pool, (client) => applyEmailChange(client, userId, codeHash));
      } catch (error) {
        if (isUniqueViolation(error)) return 'email_in_use';
        throw error;
      }
    });
  }
}

async function applyEmailChange(
  client: PoolClient,
  userId: string,
  codeHash: string,
): Promise<ConfirmedEmailChange | null> {
  const pending = await client.query<{ pending_email: string | null; email: string }>(
    'SELECT pending_email, email FROM users WHERE id = $1 FOR UPDATE',
    [userId],
  );
  const row = pending.rows[0];
  if (!row?.pending_email) return null;
  const record = await findLatestEmailChange(client, userId, row.pending_email);
  if (!record || !isUsable(record)) {
    if (record) await consumeVerification(client, record.id);
    return null;
  }
  if (!safeEqual(record.code_hash, codeHash)) {
    await recordVerificationFailure(client, record);
    return null;
  }
  await client.query(
    `UPDATE users
     SET email = pending_email, pending_email = NULL, is_verified = true, updated_at = now()
     WHERE id = $1`,
    [userId],
  );
  await consumeVerification(client, record.id);
  return { oldEmail: row.email, newEmail: row.pending_email };
}

function findLatestEmailChange(
  client: PoolClient,
  userId: string,
  pendingEmail: string,
): Promise<EmailChangeRow | null> {
  return client.query<EmailChangeRow>(
    `SELECT ev.id, ev.code_hash, ev.expires_at, ev.attempts
     FROM email_verifications ev
     WHERE ev.user_id = $1 AND ev.purpose = 'email_change'
       AND ev.consumed_at IS NULL
       AND EXISTS (SELECT 1 FROM users u WHERE u.id = $1 AND u.pending_email = $2)
     ORDER BY ev.created_at DESC
     LIMIT 1
     FOR UPDATE OF ev`,
    [userId, pendingEmail],
  ).then((result) => result.rows[0] ?? null);
}

function isUsable(record: EmailChangeRow): boolean {
  return record.attempts < 5 && new Date(record.expires_at).getTime() > Date.now();
}
