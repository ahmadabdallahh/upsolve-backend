import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { isUniqueViolation, withDatabaseError } from '../../database/with-database-error';
import { ConflictError } from '../../utils/application-error';
import type { UserAccount } from './auth.types';
import { toUserAccount, ALIASED_USER_COLUMNS, USER_COLUMNS, type UserRow } from './auth.mapper';
import type { CreateGoogleAccountInput, GoogleOAuthRepository } from './google-oauth.types';

export class PostgresGoogleOAuthRepository implements GoogleOAuthRepository {
  constructor(private readonly pool: Pool) {}

  findUserByGoogleSubject(subject: string): Promise<UserAccount | null> {
    return withDatabaseError('google_account_lookup', async () => {
      const result = await this.pool.query<UserRow>(
        `SELECT ${ALIASED_USER_COLUMNS}, (u.password_hash IS NOT NULL) AS has_password
         FROM oauth_accounts oa
         JOIN users u ON u.id = oa.user_id
         WHERE oa.provider = 'google' AND oa.provider_subject = $1`,
        [subject],
      );
      return result.rows[0] ? toUserAccount(result.rows[0]) : null;
    });
  }

  findUserByEmail(email: string): Promise<UserAccount | null> {
    return this.findUser('email', email);
  }

  findUserById(id: string): Promise<UserAccount | null> {
    return this.findUser('id', id);
  }

  hasGoogleAccount(userId: string): Promise<boolean> {
    return withDatabaseError('google_account_owner_lookup', async () => {
      const result = await this.pool.query(
        `SELECT 1 FROM oauth_accounts
         WHERE user_id = $1 AND provider = 'google'
         LIMIT 1`,
        [userId],
      );
      return result.rowCount === 1;
    });
  }

  async createGoogleAccount(input: CreateGoogleAccountInput): Promise<UserAccount | null> {
    return withDatabaseError('google_account_create', async () => {
      try {
        return await inTransaction(this.pool, async (client) => {
          const result = await client.query<UserRow>(
            `INSERT INTO users (id, username, email, password_hash, is_verified)
             VALUES ($1, $2, $3, NULL, true)
             RETURNING ${USER_COLUMNS}`,
            [input.id, input.username, input.email],
          );
          const user = result.rows[0];
          if (!user) throw new Error('Google user insert did not return a row.');
          await client.query(
            `INSERT INTO oauth_accounts (user_id, provider, provider_subject)
             VALUES ($1, 'google', $2)`,
            [user.id, input.providerSubject],
          );
          return toUserAccount(user);
        });
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    });
  }

  async linkGoogleAccount(userId: string, subject: string, verifiedEmail: string): Promise<void> {
    const outcome = await withDatabaseError('google_account_link', async () => {
      try {
        const result = await this.pool.query(
          `INSERT INTO oauth_accounts (user_id, provider, provider_subject)
           SELECT id, 'google', $3 FROM users
           WHERE id = $1 AND lower(email) = lower($2) AND is_verified = true`,
          [userId, verifiedEmail, subject],
        );
        return result.rowCount === 1 ? 'linked' : 'conflict';
      } catch (error) {
        if (isUniqueViolation(error)) return 'conflict';
        throw error;
      }
    });
    if (outcome !== 'linked') throw new ConflictError('OAUTH_ACCOUNT_ALREADY_LINKED');
  }

  async claimUnverifiedAccount(
    userId: string,
    subject: string,
    verifiedEmail: string,
  ): Promise<UserAccount | null> {
    return withDatabaseError('google_account_claim_unverified', async () => {
      try {
        return await inTransaction(this.pool, async (client) => {
          const locked = await client.query<UserRow>(
            `SELECT ${USER_COLUMNS}
             FROM users
             WHERE id = $1 AND email = $2 AND is_verified = false AND deactivated_at IS NULL
             FOR UPDATE`,
            [userId, verifiedEmail],
          );
          const row = locked.rows[0];
          if (!row) return null;
          await client.query(
            `INSERT INTO oauth_accounts (user_id, provider, provider_subject)
             VALUES ($1, 'google', $2)`,
            [userId, subject],
          );
          const updated = await client.query<UserRow>(
            `UPDATE users
             SET is_verified = true,
                 password_cleared_reason = CASE WHEN password_hash IS NOT NULL THEN 'google_claim'
                   ELSE password_cleared_reason END,
                 password_hash = NULL,
                 pending_password_hash = NULL,
                 updated_at = now()
             WHERE id = $1 AND deactivated_at IS NULL
             RETURNING ${USER_COLUMNS}`,
            [userId],
          );
          const updatedRow = updated.rows[0];
          if (!updatedRow) return null;
          return toUserAccount({ ...updatedRow, has_password: false });
        });
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    });
  }

  reactivateGoogleUser(userId: string): Promise<boolean> {
    return withDatabaseError('google_account_reactivate', async () => {
      const result = await this.pool.query(
        `UPDATE users
         SET deactivated_at = NULL, deactivated_by_admin = false, updated_at = now()
         WHERE id = $1 AND deactivated_at IS NOT NULL AND deactivated_by_admin = false`,
        [userId],
      );
      return result.rowCount === 1;
    });
  }

  private findUser(column: 'id' | 'email', value: string): Promise<UserAccount | null> {
    const query = column === 'email'
      ? `SELECT ${USER_COLUMNS} FROM users WHERE lower(email) = lower($1) LIMIT 1`
      : `SELECT ${USER_COLUMNS} FROM users WHERE id = $1 LIMIT 1`;
    return withDatabaseError(`google_user_${column}_lookup`, async () => {
      const result = await this.pool.query<UserRow>(query, [value]);
      return result.rows[0] ? toUserAccount(result.rows[0]) : null;
    });
  }
}
