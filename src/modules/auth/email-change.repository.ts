import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { isUniqueViolation, withDatabaseError } from '../../database/with-database-error';
import { ConflictError } from '../../utils/application-error';
import { safeEqual } from '../../utils/safe-equal';
import type {
  ConfirmedEmailChange,
  EmailChangeRepository,
  IssueEmailChangeInput,
} from '../users/account.types';

interface VerificationRow {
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
        if (await hasRecentUnconsumed(client, input.userId)) return false;
        await client.query(
          `UPDATE email_verifications SET consumed_at = now()
           WHERE user_id = $1 AND purpose = 'email_change' AND consumed_at IS NULL`,
          [input.userId],
        );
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

  confirmEmailChange(userId: string, codeHash: string): Promise<ConfirmedEmailChange | null> {
    return withDatabaseError('email_change_confirm', async () => {
      try {
        return await inTransaction(this.pool, async (client) => {
          const pending = await client.query<{ pending_email: string | null; email: string }>(
            'SELECT pending_email, email FROM users WHERE id = $1 FOR UPDATE',
            [userId],
          );
          const row = pending.rows[0];
          if (!row?.pending_email) return null;
          const record = await findLatestEmailChange(client, userId, row.pending_email);
          if (!record || !isUsable(record)) {
            if (record) await consume(client, record.id);
            return null;
          }
          if (!safeEqual(record.code_hash, codeHash)) {
            await recordFailure(client, record);
            return null;
          }
          await client.query(
            `UPDATE users
             SET email = pending_email, pending_email = NULL, is_verified = true, updated_at = now()
             WHERE id = $1`,
            [userId],
          );
          await consume(client, record.id);
          return { oldEmail: row.email, newEmail: row.pending_email };
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictError('EMAIL_IN_USE', 'That email is already in use.');
        throw error;
      }
    });
  }
}

async function hasRecentUnconsumed(client: PoolClient, userId: string): Promise<boolean> {
  const result = await client.query(
    `SELECT 1 FROM email_verifications
     WHERE user_id = $1 AND purpose = 'email_change' AND consumed_at IS NULL
       AND created_at > now() - interval '60 seconds'
     LIMIT 1`,
    [userId],
  );
  return Boolean(result.rows[0]);
}

function findLatestEmailChange(
  client: PoolClient,
  userId: string,
  pendingEmail: string,
): Promise<VerificationRow | null> {
  return client.query<VerificationRow>(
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

function isUsable(record: VerificationRow): boolean {
  return record.attempts < 5 && new Date(record.expires_at).getTime() > Date.now();
}

function consume(client: PoolClient, id: string): Promise<unknown> {
  return client.query('UPDATE email_verifications SET consumed_at = now() WHERE id = $1', [id]);
}

function recordFailure(client: PoolClient, record: VerificationRow): Promise<unknown> {
  return client.query(
    `UPDATE email_verifications
     SET attempts = attempts + 1,
         consumed_at = CASE WHEN attempts + 1 >= 5 THEN now() ELSE consumed_at END
     WHERE id = $1`,
    [record.id],
  );
}
