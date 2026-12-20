import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { isUniqueViolation, withDatabaseError } from '../../database/with-database-error';
import type {
  AuthRepository as AuthRepositoryContract,
  AuthAccount,
  CreateLocalAccountInput,
  LoginFailureState,
  TwoFactorChallengeInput,
  TwoFactorChallengeRef,
  UserAccount,
} from './auth.types';
import type {
  ConfirmEmailInput,
  IssueVerificationInput,
  ResetPasswordCommand,
  VerifyCodeInput,
} from './auth.types';
import { toUserAccount, USER_COLUMNS, type UserRow } from './auth.mapper';
import { VerificationRepository } from './verification.repository';

export class PostgresAuthRepository implements AuthRepositoryContract {
  private readonly verifications: VerificationRepository;

  constructor(private readonly pool: Pool) {
    this.verifications = new VerificationRepository(pool);
  }

  async createLocalAccount(input: CreateLocalAccountInput): Promise<UserAccount | null> {
    return withDatabaseError('auth_account_create', async () => {
      try {
        return await inTransaction(this.pool, async (client) => {
          // Why: the password is pending until the email is confirmed so a
          // squatter's chosen password is never active before verification.
          const result = await client.query<UserRow>(
            `INSERT INTO users (id, username, email, password_hash, pending_password_hash, is_verified)
             VALUES ($1, $2, $3, NULL, $4, false)
             RETURNING ${USER_COLUMNS}`,
            [input.id, input.username, input.email, input.passwordHash],
          );
          const user = result.rows[0];
          if (!user) throw new Error('User insert did not return a row.');
          await client.query(
            `INSERT INTO email_verifications (user_id, code_hash, purpose, expires_at)
             VALUES ($1, $2, 'email_verification', $3)`,
            [user.id, input.verificationHash, input.expiresAt],
          );
          return toUserAccount(user);
        });
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    });
  }

  async findByIdentifier(identifier: string): Promise<AuthAccount | null> {
    return withDatabaseError('auth_account_lookup', async () => {
      const result = await this.pool.query<UserRow & {
        deactivated_by_admin?: boolean | null;
        failed_login_attempts?: number | null;
        locked_until?: Date | string | null;
      }>(
        `SELECT ${USER_COLUMNS}, COALESCE(password_hash, pending_password_hash) AS password_hash,
                deactivated_by_admin, failed_login_attempts, locked_until
         FROM users
         WHERE username = lower($1) OR lower(email) = lower($1)
         LIMIT 1`,
        [identifier],
      );
      const row = result.rows[0];
      return row
        ? {
            ...toUserAccount(row),
            passwordHash: row.password_hash ?? null,
            deactivatedByAdmin: Boolean(row.deactivated_by_admin),
            failedLoginAttempts: row.failed_login_attempts ?? 0,
            lockedUntil: toOptionalIso(row.locked_until),
          }
        : null;
    });
  }

  async findByEmail(email: string): Promise<{
    id: string;
    isVerified: boolean;
    passwordHash: string | null;
    deactivatedAt?: string | null;
    twoFactorEnabled: boolean;
  } | null> {
    return withDatabaseError('auth_email_lookup', async () => {
      const result = await this.pool.query<{
        id: string;
        is_verified: boolean;
        password_hash: string | null;
        two_factor_enabled: boolean;
        deactivated_at: Date | string | null;
      }>(
        `SELECT id, is_verified, COALESCE(password_hash, pending_password_hash) AS password_hash,
                two_factor_enabled, deactivated_at
         FROM users WHERE lower(email) = lower($1) LIMIT 1`,
        [email],
      );
      const row = result.rows[0];
      return row ? {
        id: row.id,
        isVerified: row.is_verified,
        passwordHash: row.password_hash ?? null,
        twoFactorEnabled: row.two_factor_enabled,
        deactivatedAt: row.deactivated_at ? (row.deactivated_at instanceof Date ? row.deactivated_at.toISOString() : new Date(row.deactivated_at).toISOString()) : null,
      } : null;
    });
  }

  issueVerification(input: IssueVerificationInput): Promise<boolean> {
    return this.verifications.issue(input);
  }

  verifyTwoFactor(input: VerifyCodeInput): Promise<boolean> {
    return this.verifications.verifyTwoFactor(input);
  }

  createTwoFactorChallenge(input: TwoFactorChallengeInput): Promise<void> {
    return withDatabaseError('two_factor_challenge_create', async () => {
      await this.pool.query(
        `INSERT INTO two_factor_challenges (jti, user_id, email, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [input.jti, input.userId, input.email, input.expiresAt],
      );
    });
  }

  consumeTwoFactorChallenge(input: TwoFactorChallengeRef): Promise<boolean> {
    return withDatabaseError('two_factor_challenge_consume', async () => {
      const result = await this.pool.query(
        `UPDATE two_factor_challenges
         SET consumed_at = now()
         WHERE jti = $1 AND user_id = $2 AND email = $3
           AND consumed_at IS NULL AND expires_at > now()
         RETURNING jti`,
        [input.jti, input.userId, input.email],
      );
      return result.rowCount === 1;
    });
  }

  hasActiveTwoFactorChallenge(input: TwoFactorChallengeRef): Promise<boolean> {
    return withDatabaseError('two_factor_challenge_lookup', async () => {
      const result = await this.pool.query(
        `SELECT 1 FROM two_factor_challenges
         WHERE jti = $1 AND user_id = $2 AND email = $3
           AND consumed_at IS NULL AND expires_at > now()
         LIMIT 1`,
        [input.jti, input.userId, input.email],
      );
      return result.rowCount === 1;
    });
  }

  confirmEmail(input: ConfirmEmailInput): Promise<boolean> {
    return this.verifications.confirmEmail(input);
  }

  resetPassword(input: ResetPasswordCommand): Promise<boolean> {
    return this.verifications.resetPassword(input);
  }

  reactivateAccount(userId: string): Promise<boolean> {
    return withDatabaseError('auth_account_reactivate', async () => {
      const result = await this.pool.query(
        `UPDATE users
         SET deactivated_at = NULL, deactivated_by_admin = false, updated_at = now()
         WHERE id = $1 AND deactivated_at IS NOT NULL AND deactivated_by_admin = false`,
        [userId],
      );
      return result.rowCount === 1;
    });
  }

  recordLoginFailure(userId: string, now: Date): Promise<LoginFailureState> {
    return withDatabaseError('auth_login_failure_record', async () => {
      const result = await this.pool.query<{
        failed_login_attempts: number;
        locked_until: Date | string | null;
      }>(
        `UPDATE users
         SET failed_login_attempts = failed_login_attempts + 1,
             locked_until = CASE
               WHEN failed_login_attempts + 1 >= 25 THEN $2::timestamptz + interval '24 hours'
               WHEN failed_login_attempts + 1 >= 10 THEN $2::timestamptz + interval '15 minutes'
               WHEN failed_login_attempts + 1 >= 5 THEN $2::timestamptz + interval '1 minute'
               ELSE locked_until
             END,
             updated_at = now()
         WHERE id = $1
         RETURNING failed_login_attempts, locked_until`,
        [userId, now.toISOString()],
      );
      const row = result.rows[0];
      const failedAttempts = row?.failed_login_attempts ?? 0;
      return {
        failedAttempts,
        lockedUntil: toOptionalIso(row?.locked_until),
        lockoutTriggered: failedAttempts === 25,
      };
    });
  }

  clearLoginFailures(userId: string): Promise<void> {
    return withDatabaseError('auth_login_failure_clear', async () => {
      await this.pool.query(
        `UPDATE users
         SET failed_login_attempts = 0, locked_until = NULL, updated_at = now()
         WHERE id = $1 AND (failed_login_attempts <> 0 OR locked_until IS NOT NULL)`,
        [userId],
      );
    });
  }
}

function toOptionalIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
