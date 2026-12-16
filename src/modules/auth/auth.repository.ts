import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { isUniqueViolation, withDatabaseError } from '../../database/with-database-error';
import type {
  AuthRepository as AuthRepositoryContract,
  AuthAccount,
  CreateLocalAccountInput,
  UserAccount,
} from './auth.types';
import type { ConfirmEmailInput, IssueVerificationInput, ResetPasswordCommand } from './auth.types';
import { toUserAccount, type UserRow } from './auth.mapper';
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
             RETURNING id, username, email, codeforces_handle, is_verified, created_at`,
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
        `SELECT id, username, email, codeforces_handle, is_verified, created_at, password_hash
         FROM users
         WHERE username = $1 OR email = $1
         LIMIT 1`,
        [identifier],
      );
      const row = result.rows[0];
      return row ? { ...toUserAccount(row), passwordHash: row.password_hash ?? null } : null;
    });
  }

  async findByEmail(email: string): Promise<{ id: string; isVerified: boolean } | null> {
    return withDatabaseError('auth_email_lookup', async () => {
      const result = await this.pool.query<{ id: string; is_verified: boolean }>(
        'SELECT id, is_verified FROM users WHERE email = $1 LIMIT 1',
        [email],
      );
      const row = result.rows[0];
      return row ? { id: row.id, isVerified: row.is_verified } : null;
    });
  }

  issueVerification(input: IssueVerificationInput): Promise<boolean> {
    return this.verifications.issue(input);
  }

  confirmEmail(input: ConfirmEmailInput): Promise<boolean> {
    return this.verifications.confirmEmail(input);
  }

  resetPassword(input: ResetPasswordCommand): Promise<boolean> {
    return this.verifications.resetPassword(input);
  }
}
