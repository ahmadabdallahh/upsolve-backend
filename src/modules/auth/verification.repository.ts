import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import { safeEqual } from '../../utils/safe-equal';
import type { ConfirmEmailInput, IssueVerificationInput, ResetPasswordCommand } from './auth.types';

interface VerificationRow {
  id: string;
  user_id: string;
  code_hash: string;
  expires_at: Date | string;
  attempts: number;
}

export class VerificationRepository {
  constructor(private readonly pool: Pool) {}

  issue(input: IssueVerificationInput): Promise<boolean> {
    return withDatabaseError('verification_issue', () =>
      inTransaction(this.pool, async (client) => {
        const verified = input.purpose === 'password_reset' ? null : false;
        const account = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE id = $1 AND email = $2 AND ($3::boolean IS NULL OR is_verified = $3) FOR UPDATE',
          [input.userId, input.email, verified],
        );
        const userId = account.rows[0]?.id;
        if (!userId) return false;
        await client.query(
          `UPDATE email_verifications SET consumed_at = now()
           WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`,
          [userId, input.purpose],
        );
        await client.query(
          `INSERT INTO email_verifications (user_id, code_hash, purpose, expires_at)
           VALUES ($1, $2, $3, $4)`,
          [userId, input.codeHash, input.purpose, input.expiresAt],
        );
        return true;
      }));
  }

  confirmEmail(input: ConfirmEmailInput): Promise<boolean> {
    return withDatabaseError('email_verification', () =>
      inTransaction(this.pool, async (client) => {
        const record = await this.verify(client, input.email, input.userId, 'email_verification', input.codeHash);
        if (!record) return false;
        await this.consume(client, record.id);
        await client.query('UPDATE users SET is_verified = true, updated_at = now() WHERE id = $1', [record.user_id]);
        return true;
      }));
  }

  resetPassword(input: ResetPasswordCommand): Promise<boolean> {
    return withDatabaseError('password_reset', () =>
      inTransaction(this.pool, async (client) => {
        const record = await this.verify(client, input.email, input.userId, 'password_reset', input.codeHash);
        if (!record) return false;
        await client.query('UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2', [
          input.passwordHash,
          record.user_id,
        ]);
        await this.consume(client, record.id);
        await client.query("DELETE FROM session WHERE sess->>'userId' = $1", [record.user_id]);
        return true;
      }));
  }

  private async verify(
    client: PoolClient,
    email: string,
    userId: string,
    purpose: 'email_verification' | 'password_reset',
    codeHash: string,
  ): Promise<VerificationRow | null> {
    const record = await this.findLatest(client, email, userId, purpose);
    if (!record) return null;
    if (!this.isUsable(record)) {
      await this.consume(client, record.id);
      return null;
    }
    if (!safeEqual(record.code_hash, codeHash)) {
      await this.recordFailure(client, record);
      return null;
    }
    return record;
  }

  private findLatest(
    client: PoolClient,
    email: string,
    userId: string,
    purpose: 'email_verification' | 'password_reset',
  ): Promise<VerificationRow | null> {
    return client.query<VerificationRow>(
      `SELECT ev.id, ev.user_id, ev.code_hash, ev.expires_at, ev.attempts
       FROM email_verifications ev
       JOIN users u ON u.id = ev.user_id
       WHERE u.email = $1 AND u.id = $2 AND ev.purpose = $3 AND ev.consumed_at IS NULL
       ORDER BY ev.created_at DESC
       LIMIT 1
       FOR UPDATE OF ev`,
      [email, userId, purpose],
    ).then((result) => result.rows[0] ?? null);
  }

  private isUsable(record: VerificationRow): boolean {
    return record.attempts < 5 && new Date(record.expires_at).getTime() > Date.now();
  }

  private consume(client: PoolClient, id: string): Promise<unknown> {
    return client.query('UPDATE email_verifications SET consumed_at = now() WHERE id = $1', [id]);
  }

  private recordFailure(client: PoolClient, record: VerificationRow): Promise<unknown> {
    return client.query(
      `UPDATE email_verifications
       SET attempts = attempts + 1,
           consumed_at = CASE WHEN attempts + 1 >= 5 THEN now() ELSE consumed_at END
       WHERE id = $1`,
      [record.id],
    );
  }
}
