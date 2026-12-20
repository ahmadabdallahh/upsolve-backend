import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import type { UserAccount } from '../auth/auth.types';
import { RBAC_ADMIN_ADVISORY_LOCK_SQL } from '../rbac/rbac.constants';
import { isLastActiveAdmin } from '../rbac/rbac.rules';
import { toUserAccount, USER_COLUMNS, type UserRow } from '../auth/auth.mapper';
import { VerificationRepository } from '../auth/verification.repository';
import type {
  AccountCredentials,
  AccountMutationOutcome,
  AccountRepository,
  ConfirmTwoFactorSetupInput,
  IssueTwoFactorSetupInput,
  LinkedOAuthAccount,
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
        two_factor_enabled: boolean;
        deactivated_at: Date | string | null;
        password_hash: string | null;
      }>(
        `SELECT id, email, is_verified, two_factor_enabled, deactivated_at, password_hash
         FROM users WHERE id = $1`,
        [userId],
      );
      const row = result.rows[0];
      return row
        ? {
            id: row.id,
            email: row.email,
            isVerified: row.is_verified,
            twoFactorEnabled: row.two_factor_enabled,
            deactivatedAt: row.deactivated_at
              ? (row.deactivated_at instanceof Date
                ? row.deactivated_at.toISOString()
                : new Date(row.deactivated_at).toISOString())
              : null,
            passwordHash: row.password_hash,
          }
        : null;
    });
  }

  findUserAccount(userId: string): Promise<UserAccount | null> {
    return withDatabaseError('account_user_lookup', async () => {
      const result = await this.pool.query<UserRow>(
        `SELECT ${USER_COLUMNS}
         FROM users WHERE id = $1`,
        [userId],
      );
      return result.rows[0] ? toUserAccount(result.rows[0]) : null;
    });
  }

  emailInUse(email: string, excludeUserId: string): Promise<boolean> {
    return withDatabaseError('account_email_in_use', async () => {
      const result = await this.pool.query(
        'SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2 LIMIT 1',
        [email, excludeUserId],
      );
      return result.rowCount === 1;
    });
  }

  updatePassword(userId: string, passwordHash: string, currentSessionId?: string): Promise<boolean> {
    return withDatabaseError('account_password_update', () => inTransaction(this.pool, async (client) => {
      const result = await client.query(
        'UPDATE users SET password_hash = $2, password_cleared_reason = NULL, updated_at = now() WHERE id = $1',
        [userId, passwordHash],
      );
      if (result.rowCount !== 1) return false;
      if (currentSessionId) {
        await client.query(
          "DELETE FROM session WHERE sess->>'userId' = $1 AND sid <> $2",
          [userId, currentSessionId],
        );
      }
      return true;
    }));
  }

  deactivateAccount(userId: string): Promise<AccountMutationOutcome> {
    return withDatabaseError('account_deactivate', () =>
      inTransaction(this.pool, async (client) => {
        await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
        const activeAdmins = await client.query<{ id: string }>(
          "SELECT id FROM users WHERE role = 'admin' AND deactivated_at IS NULL FOR UPDATE",
        );
        if (isLastActiveAdmin(activeAdmins.rows, userId)) return 'last_admin';
        const updated = await client.query(
          `UPDATE users
           SET deactivated_at = COALESCE(deactivated_at, now()), deactivated_by_admin = false, updated_at = now()
           WHERE id = $1`,
          [userId],
        );
        if (updated.rowCount !== 1) return 'not_found';
        await client.query("DELETE FROM session WHERE sess->>'userId' = $1", [userId]);
        return 'ok';
      }));
  }

  deleteAccount(userId: string): Promise<AccountMutationOutcome> {
    return withDatabaseError('account_delete', () =>
      inTransaction(this.pool, async (client) => {
        await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
        const activeAdmins = await client.query<{ id: string }>(
          "SELECT id FROM users WHERE role = 'admin' AND deactivated_at IS NULL FOR UPDATE",
        );
        if (isLastActiveAdmin(activeAdmins.rows, userId)) return 'last_admin';
        await client.query("DELETE FROM session WHERE sess->>'userId' = $1", [userId]);
        await client.query(
          `UPDATE auth_events
           SET user_id = NULL, ip = NULL, user_agent = NULL
           WHERE user_id = $1`,
          [userId],
        );
        await client.query(
          `UPDATE admin_audit_events
           SET actor_user_id = CASE WHEN actor_user_id = $1 THEN NULL ELSE actor_user_id END,
               target_user_id = CASE WHEN target_user_id = $1 THEN NULL ELSE target_user_id END,
               ip = CASE WHEN actor_user_id = $1 OR target_user_id = $1 THEN NULL ELSE ip END,
               user_agent = CASE WHEN actor_user_id = $1 OR target_user_id = $1 THEN NULL ELSE user_agent END,
               metadata = (
                 CASE WHEN metadata ? 'email' THEN metadata - 'email' ELSE metadata END
               )
               || CASE WHEN metadata->'actor'->>'id' = $2
                   THEN jsonb_build_object('actor', (metadata->'actor') - 'email' - 'username')
                   ELSE '{}'::jsonb END
               || CASE WHEN metadata->'target'->>'id' = $2
                   THEN jsonb_build_object('target', (metadata->'target') - 'email' - 'username')
                   ELSE '{}'::jsonb END
           WHERE actor_user_id = $1
              OR target_user_id = $1
              OR metadata->'actor'->>'id' = $2
              OR metadata->'target'->>'id' = $2`,
          [userId, userId],
        );
        await client.query(
          `DELETE FROM mail_outbox
           WHERE lower(recipient) = (SELECT lower(email) FROM users WHERE id = $1)`,
          [userId],
        );
        const result = await client.query('DELETE FROM users WHERE id = $1', [userId]);
        return result.rowCount === 1 ? 'ok' : 'not_found';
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

  issueTwoFactorSetup(input: IssueTwoFactorSetupInput): Promise<boolean> {
    return this.verifications.issue({ ...input, purpose: 'two_factor_setup' });
  }

  confirmTwoFactorSetup(input: ConfirmTwoFactorSetupInput): Promise<boolean> {
    return this.verifications.confirmTwoFactorSetup(input);
  }

  setTwoFactorEnabled(userId: string, enabled: boolean): Promise<UserAccount | null> {
    return withDatabaseError('two_factor_toggle', async () => {
      const result = await this.pool.query<UserRow>(
        `UPDATE users SET two_factor_enabled = $2, updated_at = now()
         WHERE id = $1
         RETURNING ${USER_COLUMNS}`,
        [userId, enabled],
      );
      return result.rows[0] ? toUserAccount(result.rows[0]) : null;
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
