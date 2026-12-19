import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { isForeignKeyViolation, withDatabaseError } from '../../database/with-database-error';
import { insertAdminAuditEvent } from './admin-audit.repository';
import type {
  AdminRevokeSessionsInput,
  AdminRevokeSessionsOutcome,
  AdminRoleChangeInput,
  AdminUserMutationInput,
  AdminUserMutationOutcome,
} from './admin.types';
import {
  ADMIN_USER_COLUMNS,
  countActiveAdmins,
  lockAdminUser,
  mapAdminUser,
  runAdminTransaction,
  type AdminUserRow,
} from './admin.repository.shared';
import { isLastActiveAdminCount, isRoleAssignmentEligible } from './rbac.rules';
import type { AdminAuditAction, RequestAuditContext } from './rbac.types';

export class PostgresAdminUserMutationsRepository {
  constructor(private readonly pool: Pool) {}

  changeRole(input: AdminRoleChangeInput): Promise<AdminUserMutationOutcome> {
    return runAdminTransaction(this.pool, 'admin_role_change', async (client) => {
      const row = await lockAdminUser(client, input.targetUserId);
      if (!row) return { status: 'not_found' };
      if (row.role === input.toRole) {
        return { status: 'unchanged', user: mapAdminUser(row) };
      }
      if (row.role === 'admin' && row.deactivated_at === null && input.toRole !== 'admin') {
        const activeAdmins = await countActiveAdmins(client);
        if (isLastActiveAdminCount(activeAdmins)) return { status: 'last_admin' };
      }
      if (!isRoleAssignmentEligible({
        isVerified: row.is_verified,
        deactivatedAt: row.deactivated_at,
      }, input.toRole)) {
        return { status: 'not_eligible' };
      }
      const updatedRow = await updateUserRole(client, input);
      await insertAudit(client, {
        actorUserId: input.actorUserId,
        targetUserId: input.targetUserId,
        action: 'role_changed',
        metadata: { fromRole: row.role, toRole: input.toRole },
        context: input.context,
      });
      return { status: 'changed', user: mapAdminUser(updatedRow) };
    }, { advisoryLock: true });
  }

  deactivateUser(input: AdminUserMutationInput): Promise<AdminUserMutationOutcome> {
    return runAdminTransaction(this.pool, 'admin_user_deactivate', async (client) => {
      const row = await lockAdminUser(client, input.targetUserId);
      if (!row) return { status: 'not_found' };
      if (row.deactivated_at !== null) {
        if (row.deactivated_by_admin) {
          return { status: 'unchanged', user: mapAdminUser(row) };
        }
        const elevated = await client.query<AdminUserRow>(
          `UPDATE users SET deactivated_by_admin = true, updated_at = now()
           WHERE id = $1
           RETURNING ${ADMIN_USER_COLUMNS}`,
          [input.targetUserId],
        );
        const elevatedRow = elevated.rows[0];
        if (!elevatedRow) throw new Error('User deactivate did not return a row.');
        await client.query("DELETE FROM session WHERE sess->>'userId' = $1", [input.targetUserId]);
        await insertAudit(client, {
          actorUserId: input.actorUserId,
          targetUserId: input.targetUserId,
          action: 'user_deactivated',
          metadata: { previousDeactivatedByAdmin: false },
          context: input.context,
        });
        return { status: 'changed', user: mapAdminUser(elevatedRow) };
      }
      if (row.role === 'admin') {
        const activeAdmins = await countActiveAdmins(client);
        if (isLastActiveAdminCount(activeAdmins)) return { status: 'last_admin' };
      }
      const updated = await client.query<AdminUserRow>(
        `UPDATE users SET deactivated_at = now(), deactivated_by_admin = true, updated_at = now()
         WHERE id = $1
         RETURNING ${ADMIN_USER_COLUMNS}`,
        [input.targetUserId],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw new Error('User deactivate did not return a row.');
      await client.query("DELETE FROM session WHERE sess->>'userId' = $1", [input.targetUserId]);
      await insertAudit(client, {
        actorUserId: input.actorUserId,
        targetUserId: input.targetUserId,
        action: 'user_deactivated',
        metadata: {},
        context: input.context,
      });
      return { status: 'changed', user: mapAdminUser(updatedRow) };
    }, { advisoryLock: true });
  }

  reactivateUser(input: AdminUserMutationInput): Promise<AdminUserMutationOutcome> {
    return runAdminTransaction(this.pool, 'admin_user_reactivate', async (client) => {
      const row = await lockAdminUser(client, input.targetUserId);
      if (!row) return { status: 'not_found' };
      if (row.deactivated_at === null) {
        return { status: 'unchanged', user: mapAdminUser(row) };
      }
      const updated = await client.query<AdminUserRow>(
        `UPDATE users SET deactivated_at = NULL, deactivated_by_admin = false, updated_at = now()
         WHERE id = $1
         RETURNING ${ADMIN_USER_COLUMNS}`,
        [input.targetUserId],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw new Error('User reactivate did not return a row.');
      await insertAudit(client, {
        actorUserId: input.actorUserId,
        targetUserId: input.targetUserId,
        action: 'user_reactivated',
        metadata: {},
        context: input.context,
      });
      return { status: 'changed', user: mapAdminUser(updatedRow) };
    });
  }

  revokeSessions(input: AdminRevokeSessionsInput): Promise<AdminRevokeSessionsOutcome> {
    return withDatabaseError('admin_sessions_revoke', async () => {
      try {
        return await inTransaction(this.pool, async (client) => {
          const user = await client.query<{ id: string }>(
            'SELECT id FROM users WHERE id = $1 FOR UPDATE',
            [input.targetUserId],
          );
          if (!user.rows[0]) return { status: 'not_found' };
          const deleted = await client.query(
            "DELETE FROM session WHERE sess->>'userId' = $1",
            [input.targetUserId],
          );
          const revokedSessions = deleted.rowCount ?? 0;
          await insertAudit(client, {
            actorUserId: input.actorUserId,
            targetUserId: input.targetUserId,
            action: 'user_sessions_revoked',
            metadata: { revokedSessions },
            context: input.context,
          });
          return { status: 'revoked', revokedSessions };
        });
      } catch (error) {
        // Why: a concurrent user deletion can invalidate the audit FK after the lock check.
        if (isForeignKeyViolation(error)) return { status: 'not_found' };
        throw error;
      }
    });
  }
}

async function updateUserRole(
  client: PoolClient,
  input: AdminRoleChangeInput,
): Promise<AdminUserRow> {
  const updated = await client.query<AdminUserRow>(
    `UPDATE users SET role = $2, updated_at = now()
     WHERE id = $1
     RETURNING ${ADMIN_USER_COLUMNS}`,
    [input.targetUserId, input.toRole],
  );
  const updatedRow = updated.rows[0];
  if (!updatedRow) throw new Error('User update did not return a row.');
  return updatedRow;
}

interface AuditEntry {
  actorUserId: string;
  targetUserId: string;
  action: AdminAuditAction;
  metadata: Record<string, unknown>;
  context: RequestAuditContext;
}

function insertAudit(client: PoolClient, input: AuditEntry): Promise<void> {
  return insertAdminAuditEvent(client, {
    actorUserId: input.actorUserId,
    targetUserId: input.targetUserId,
    action: input.action,
    metadata: input.metadata,
    ip: input.context.ip,
    userAgent: input.context.userAgent,
  });
}
