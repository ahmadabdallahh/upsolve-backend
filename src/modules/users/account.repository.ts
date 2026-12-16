import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import type { UserAccount } from '../auth/auth.types';
import { toUserAccount, type UserRow } from '../auth/auth.mapper';
import { VerificationRepository } from '../auth/verification.repository';
import type {
  AccountCredentials,
  AccountRepository,
  LinkedOAuthAccount,
  RequestEmailChangeCommand,
  UnlinkGoogleResult,
} from './account.types';

export class PostgresAccountRepository implements AccountRepository {
  private readonly verifications: VerificationRepository;

  constructor(private readonly pool: Pool) {
    this.verifications = new VerificationRepository(pool);
  }

  findAccount(userId: string): Promise<AccountCredentials | null> {
    return withDatabaseError('account_credentials_lookup', async () => {
      const result = await this.pool.query<{
        id: string;
        email: string;
        is_verified: boolean;
        password_hash: string | null;
      }>(
        `SELECT id, email, is_verified, password_hash
         FROM users WHERE id = $1`,
        [userId],
      );
      const row = result.rows[0];
      return row
        ? { id: row.id, email: row.email, isVerified: row.is_verified, passwordHash: row.password_hash }
        : null;
    });
  }

  requestEmailChange(input: RequestEmailChangeCommand): Promise<boolean> {
    return withDatabaseError('email_change_request', () =>
      inTransaction(this.pool, async (client) => {
        const updated = await client.query(
          `UPDATE users
           SET pending_email = $2, updated_at = now()
           WHERE id = $1 AND is_verified = true
           RETURNING id`,
          [input.userId, input.newEmail],
        );
        if (!updated.rows[0]) return false;
        await client.query(
          `UPDATE email_verifications SET consumed_at = now()
           WHERE user_id = $1 AND purpose = 'email_change' AND consumed_at IS NULL`,
          [input.userId],
        );
        await client.query(
          `INSERT INTO email_verifications (user_id, code_hash, purpose, expires_at)
           VALUES ($1, $2, 'email_change', $3)`,
          [input.userId, input.codeHash, input.expiresAt],
        );
        return true;
      }));
  }

  async confirmEmailChange(
    userId: string,
    codeHash: string,
  ): Promise<{ oldEmail: string; newEmail: string; user: UserAccount } | null> {
    const changed = await this.verifications.confirmEmailChange({ userId, codeHash });
    if (!changed) return null;
    const user = await withDatabaseError('email_change_user_lookup', async () => {
      const result = await this.pool.query<UserRow>(
        `SELECT id, username, email, codeforces_handle, is_verified, created_at
         FROM users WHERE id = $1`,
        [userId],
      );
      return result.rows[0] ? toUserAccount(result.rows[0]) : null;
    });
    return user ? { ...changed, user } : null;
  }

  updatePassword(userId: string, passwordHash: string): Promise<boolean> {
    return withDatabaseError('account_password_update', async () => {
      const result = await this.pool.query(
        'UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1',
        [userId, passwordHash],
      );
      return result.rowCount === 1;
    });
  }

  deleteAccount(userId: string): Promise<boolean> {
    return withDatabaseError('account_delete', () =>
      inTransaction(this.pool, async (client) => {
        await client.query("DELETE FROM session WHERE sess->>'userId' = $1", [userId]);
        const result = await client.query('DELETE FROM users WHERE id = $1', [userId]);
        return result.rowCount === 1;
      }));
  }

  listGoogleAccounts(userId: string): Promise<LinkedOAuthAccount[]> {
    return withDatabaseError('google_accounts_list', async () => {
      const result = await this.pool.query<{ created_at: Date | string }>(
        `SELECT created_at FROM oauth_accounts
         WHERE user_id = $1 AND provider = 'google'
         ORDER BY created_at DESC`,
        [userId],
      );
      return result.rows.map((row) => ({
        provider: 'google' as const,
        linkedAt: row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString(),
      }));
    });
  }

  unlinkGoogleAccount(userId: string): Promise<UnlinkGoogleResult> {
    return withDatabaseError('google_account_unlink', () =>
      inTransaction(this.pool, async (client) => {
        const user = await client.query<{ password_hash: string | null }>(
          'SELECT password_hash FROM users WHERE id = $1 FOR UPDATE',
          [userId],
        );
        if (!user.rows[0]) return { status: 'user_not_found' };
        const linked = await client.query(
          `SELECT 1 FROM oauth_accounts
           WHERE user_id = $1 AND provider = 'google'
           FOR UPDATE`,
          [userId],
        );
        if (!linked.rows[0]) return { status: 'not_linked' };
        if (!user.rows[0].password_hash) return { status: 'no_password' };
        await client.query("DELETE FROM oauth_accounts WHERE user_id = $1 AND provider = 'google'", [userId]);
        return { status: 'unlinked' };
      }));
  }
}
