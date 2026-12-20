import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { isDeadlockDetected, withDatabaseError } from '../../database/with-database-error';
import { safeEqual } from '../../utils/safe-equal';
import type { VerificationPurpose } from './auth-crypto';
import type { ConfirmEmailInput, IssueVerificationInput, ResetPasswordCommand, VerifyCodeInput } from './auth.types';
import {
  consumePendingVerifications,
  consumeVerification,
  hasRecentVerification,
  isVerificationUsable,
  recordVerificationFailure,
} from './verification.helpers';

interface VerificationRow {
  id: string;
  user_id: string;
  code_hash: string;
  expires_at: Date | string;
  attempts: number;
  clear_password_on_confirm?: boolean;
}

async function withDeadlockRetry<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isDeadlockDetected(error)) throw error;
    return work();
  }
}

export class VerificationRepository {
  constructor(private readonly pool: Pool) {}

  issue(input: IssueVerificationInput): Promise<boolean> {
    return withDatabaseError('verification_issue', () =>
      withDeadlockRetry(() => inTransaction(this.pool, async (client) => {
        const verified = input.purpose === 'password_reset'
          ? null
          : input.purpose === 'two_factor' || input.purpose === 'two_factor_setup';
        const account = await client.query<{ id: string }>(
          `SELECT id FROM users WHERE id = $1 AND lower(email) = lower($2)
           AND ($3::boolean IS NULL OR is_verified = $3)
           AND ($3::boolean IS NOT TRUE OR deactivated_at IS NULL)
           FOR UPDATE`,
          [input.userId, input.email, verified],
        );
        if (!account.rows[0]) return false;
        if (input.pendingPasswordHash !== undefined && input.purpose === 'email_verification') {
          await client.query(
            `UPDATE users SET pending_password_hash = $2, updated_at = now() WHERE id = $1`,
            [input.userId, input.pendingPasswordHash],
          );
        }
        // Collision claims keep an existing unconsumed code confirmable during the
        // cooldown: the pending password above still moves to the latest signup.
        if (!input.forceNew && await hasRecentVerification(client, input.userId, input.purpose, false)) {
          return false;
        }
        await consumePendingVerifications(client, input.userId, input.purpose);
        await client.query(
          `INSERT INTO email_verifications
             (user_id, code_hash, purpose, expires_at, clear_password_on_confirm)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            input.userId,
            input.codeHash,
            input.purpose,
            input.expiresAt,
            input.clearPasswordOnConfirm === true,
          ],
        );
        return true;
      })));
  }

  confirmEmail(input: ConfirmEmailInput): Promise<boolean> {
    return withDatabaseError('email_verification', () =>
      withDeadlockRetry(() => inTransaction(this.pool, async (client) => {
        const record = await this.verify(client, input.email, input.userId, 'email_verification', input.codeHash);
        if (!record) return false;
        await consumeVerification(client, record.id);
        const clearsPassword = record.clear_password_on_confirm === true;
        await client.query(
          `UPDATE users
           SET is_verified = true,
               password_hash = CASE WHEN $2::boolean THEN NULL
                 ELSE COALESCE(pending_password_hash, password_hash) END,
               pending_password_hash = NULL,
               password_cleared_reason = CASE WHEN $2::boolean THEN 'email_verification_claim'
                 ELSE password_cleared_reason END,
               updated_at = now()
           WHERE id = $1`,
          [record.user_id, clearsPassword],
        );
        return true;
      })));
  }

  verifyTwoFactor(input: VerifyCodeInput): Promise<boolean> {
    return withDatabaseError('two_factor_login', () =>
      withDeadlockRetry(() => inTransaction(this.pool, async (client) => {
        const record = await this.verify(client, input.email, input.userId, 'two_factor', input.codeHash);
        if (!record) return false;
        await consumeVerification(client, record.id);
        return true;
      })));
  }

  confirmTwoFactorSetup(input: VerifyCodeInput): Promise<boolean> {
    return withDatabaseError('two_factor_setup', () =>
      withDeadlockRetry(() => inTransaction(this.pool, async (client) => {
        const record = await this.verify(client, input.email, input.userId, 'two_factor_setup', input.codeHash);
        if (!record) return false;
        await consumeVerification(client, record.id);
        await client.query(
          'UPDATE users SET two_factor_enabled = true, updated_at = now() WHERE id = $1',
          [record.user_id],
        );
        return true;
      })));
  }

  resetPassword(input: ResetPasswordCommand): Promise<boolean> {
    return withDatabaseError('password_reset', () =>
      withDeadlockRetry(() => inTransaction(this.pool, async (client) => {
        const record = await this.verify(client, input.email, input.userId, 'password_reset', input.codeHash);
        if (!record) return false;
        await client.query(
          `UPDATE users
           SET password_hash = $1,
               pending_password_hash = NULL,
               failed_login_attempts = 0,
               locked_until = NULL,
               password_cleared_reason = NULL,
               updated_at = now()
           WHERE id = $2`,
          [input.passwordHash, record.user_id],
        );
        await consumeVerification(client, record.id);
        await client.query("DELETE FROM session WHERE sess->>'userId' = $1", [record.user_id]);
        return true;
      })));
  }

  private async verify(
    client: PoolClient,
    email: string,
    userId: string,
    purpose: VerificationPurpose,
    codeHash: string,
  ): Promise<VerificationRow | null> {
    // Why: every mutation locks users before email_verifications to avoid 40P01 deadlocks.
    const owner = await client.query<{ id: string }>(
      'SELECT id FROM users WHERE id = $1 AND lower(email) = lower($2) FOR UPDATE',
      [userId, email],
    );
    if (!owner.rows[0]) return null;
    const record = await this.findLatest(client, email, userId, purpose);
    if (!record) return null;
    if (!isVerificationUsable(record)) {
      await consumeVerification(client, record.id);
      return null;
    }
    if (!safeEqual(record.code_hash, codeHash)) {
      await recordVerificationFailure(client, record);
      return null;
    }
    return record;
  }

  private findLatest(
    client: PoolClient,
    email: string,
    userId: string,
    purpose: VerificationPurpose,
  ): Promise<VerificationRow | null> {
    return client.query<VerificationRow>(
      `SELECT ev.id, ev.user_id, ev.code_hash, ev.expires_at, ev.attempts,
              ev.clear_password_on_confirm
       FROM email_verifications ev
       JOIN users u ON u.id = ev.user_id
       WHERE lower(u.email) = lower($1) AND u.id = $2 AND ev.purpose = $3 AND ev.consumed_at IS NULL
       ORDER BY ev.created_at DESC
       LIMIT 1
       FOR UPDATE OF ev`,
      [email, userId, purpose],
    ).then((result) => result.rows[0] ?? null);
  }
}
