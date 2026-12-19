import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import { insertAdminAuditEvent } from './admin-audit.repository';
import { RBAC_ADMIN_ADVISORY_LOCK_SQL } from './rbac.constants';
import type {
  RoleBootstrapOutcome,
  RoleBootstrapRepository,
  RoleLookup,
  UserAccessState,
  UserRole,
} from './rbac.types';

interface AccessStateRow {
  role: UserRole;
  is_verified: boolean;
  deactivated_at: Date | string | null;
}

export class PostgresRbacRepository implements RoleLookup, RoleBootstrapRepository {
  constructor(private readonly pool: Pool) {}

  findAccessState(userId: string): Promise<UserAccessState | null> {
    return withDatabaseError('rbac_access_lookup', async () => {
      const result = await this.pool.query<AccessStateRow>(
        'SELECT role, is_verified, deactivated_at FROM users WHERE id = $1',
        [userId],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        role: row.role,
        isVerified: row.is_verified,
        deactivatedAt: row.deactivated_at === null ? null : toIso(row.deactivated_at),
      };
    });
  }

  bootstrapInitialAdmin(normalizedEmail: string): Promise<RoleBootstrapOutcome> {
    return withDatabaseError('rbac_admin_bootstrap', () => inTransaction(
      this.pool,
      async (client): Promise<RoleBootstrapOutcome> => {
        await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
        const active = await client.query<{ has_active_admin: boolean }>(
          `SELECT EXISTS(
             SELECT 1 FROM users WHERE role = 'admin' AND deactivated_at IS NULL
           ) AS has_active_admin`,
        );
        if (active.rows[0]?.has_active_admin) return 'admin_exists';
        const candidate = await client.query<{ id: string }>(
          `SELECT id
           FROM users
           WHERE lower(email) = lower($1) AND is_verified = true AND deactivated_at IS NULL
           FOR UPDATE`,
          [normalizedEmail],
        );
        const id = candidate.rows[0]?.id;
        if (!id) return 'no_candidate';
        await client.query(
          `UPDATE users SET role = 'admin', updated_at = now() WHERE id = $1`,
          [id],
        );
        await insertAdminAuditEvent(client, {
          actorUserId: null,
          targetUserId: id,
          action: 'admin_bootstrapped',
          metadata: { email: normalizedEmail },
          ip: null,
          userAgent: null,
        });
        return 'promoted';
      },
    ));
  }
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
