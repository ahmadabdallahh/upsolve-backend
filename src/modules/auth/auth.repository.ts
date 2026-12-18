import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { isUniqueViolation, withDatabaseError } from '../../database/with-database-error';
import type {
  AuthRepository as AuthRepositoryContract,
  AuthAccount,
  CreateLocalAccountInput,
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
          const result = await client.query<UserRow>(
            `INSERT INTO users (id, username, email, password_hash, is_verified)
             VALUES ($1, $2, $3, $4, false)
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
      const result = await this.pool.query<UserRow>(
        `SELECT ${USER_COLUMNS}, password_hash
         FROM users
         WHERE username = $1 OR email = $1
         LIMIT 1`,
        [identifier],
      );
      const row = result.rows[0];
      return row ? { ...toUserAccount(row), passwordHash: row.password_hash ?? null } : null;
    });
  }

  async findByEmail(email: string): Promise<{
    id: string;
    isVerified: boolean;
    deactivatedAt?: string | null;
    twoFactorEnabled: boolean;
  } | null> {
    return withDatabaseError('auth_email_lookup', async () => {
      const result = await this.pool.query<{
        id: string;
        is_verified: boolean;
        two_factor_enabled: boolean;
        deactivated_at: Date | string | null;
      }>(
        'SELECT id, is_verified, two_factor_enabled, deactivated_at FROM users WHERE email = $1 LIMIT 1',
        [email],
      );
      const row = result.rows[0];
      return row ? {
        id: row.id,
        isVerified: row.is_verified,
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
         WHERE id = $1 AND deactivated_at IS NOT NULL`,
        [userId],
      );
      return result.rowCount === 1;
    });
  }
}
