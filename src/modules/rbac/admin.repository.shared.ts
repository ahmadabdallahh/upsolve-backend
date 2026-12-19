import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import { normalizeUserLinks } from '../users/profile.types';
import type { AdminUserSummary } from './admin.types';
import { RBAC_ADMIN_ADVISORY_LOCK_SQL } from './rbac.constants';
import type { UserRole } from './rbac.types';

export const ADMIN_USER_COLUMNS = `id, username, email, role, is_verified, codeforces_handle, created_at,
  display_name, bio, links, avatar_key, deactivated_at, deactivated_by_admin`;

export const ADMIN_USER_COLUMNS_ALIASED = `u.id, u.username, u.email, u.role, u.is_verified, u.codeforces_handle,
  u.created_at, u.display_name, u.bio, u.links, u.avatar_key, u.deactivated_at, u.deactivated_by_admin`;

export interface AdminUserRow {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  is_verified: boolean;
  codeforces_handle: string | null;
  created_at: Date | string;
  display_name: string | null;
  bio: string | null;
  links: unknown;
  avatar_key: string | null;
  deactivated_at: Date | string | null;
  deactivated_by_admin: boolean;
}

export function runAdminTransaction<T>(
  pool: Pool,
  operation: string,
  work: (client: PoolClient) => Promise<T>,
  options: { advisoryLock?: boolean } = {},
): Promise<T> {
  return withDatabaseError(operation, () => inTransaction(pool, async (client) => {
    if (options.advisoryLock) await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
    return work(client);
  }));
}

export async function lockAdminUser(
  client: PoolClient,
  userId: string,
): Promise<AdminUserRow | undefined> {
  const found = await client.query<AdminUserRow>(
    `SELECT ${ADMIN_USER_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
    [userId],
  );
  return found.rows[0];
}

export async function countActiveAdmins(client: PoolClient): Promise<number> {
  const result = await client.query<{ count: number }>(
    "SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin' AND deactivated_at IS NULL",
  );
  return Number(result.rows[0]?.count ?? 0);
}

export function mapAdminUser(row: AdminUserRow): AdminUserSummary {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    isVerified: row.is_verified,
    codeforcesHandle: row.codeforces_handle ?? null,
    displayName: row.display_name ?? null,
    bio: row.bio ?? null,
    links: normalizeUserLinks(row.links),
    avatarUrl: row.avatar_key
      ? `/api/v1/avatars/${row.id}?v=${encodeURIComponent(row.avatar_key)}`
      : null,
    deactivatedAt: toNullableIso(row.deactivated_at),
    createdAt: toIso(row.created_at),
  };
}

export function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function toNullableIso(value: Date | string | null): string | null {
  return value === null ? null : toIso(value);
}
