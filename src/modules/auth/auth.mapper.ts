import type { UserAccount } from './auth.types';
import { normalizeUserLinks } from '../users/profile.types';
import type { UserRole } from '../rbac/rbac.types';

export const USER_COLUMNS = `id, username, email, role, codeforces_handle, is_verified, created_at,
  display_name, bio, links, avatar_key, deactivated_at, two_factor_enabled`;

export const ALIASED_USER_COLUMNS = `u.id, u.username, u.email, u.role, u.codeforces_handle,
  u.is_verified, u.created_at, u.display_name, u.bio, u.links, u.avatar_key, u.deactivated_at,
  u.two_factor_enabled`;

export interface UserRow {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  is_verified: boolean;
  created_at: Date | string;
  codeforces_handle?: string | null;
  pending_email?: string | null;
  password_hash?: string | null;
  display_name?: string | null;
  bio?: string | null;
  links?: unknown;
  avatar_key?: string | null;
  deactivated_at?: Date | string | null;
  deactivated_by_admin?: boolean | null;
  two_factor_enabled?: boolean;
  has_password?: boolean;
}

export function toUserAccount(row: UserRow): UserAccount {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role ?? 'user',
    codeforcesHandle: row.codeforces_handle ?? null,
    isVerified: row.is_verified,
    createdAt: toIso(row.created_at),
    displayName: row.display_name ?? null,
    bio: row.bio ?? null,
    links: normalizeUserLinks(row.links),
    avatarUrl: avatarUrl(row.id, row.avatar_key ?? null),
    deactivatedAt: row.deactivated_at ? toIso(row.deactivated_at) : null,
    twoFactorEnabled: Boolean(row.two_factor_enabled),
    ...(row.has_password !== undefined ? { hasLocalPassword: row.has_password } : {}),
  };
}

export function publicUser(user: UserAccount): UserAccount {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    codeforcesHandle: user.codeforcesHandle,
    isVerified: user.isVerified,
    createdAt: user.createdAt,
    ...(user.displayName !== undefined ? { displayName: user.displayName } : {}),
    ...(user.bio !== undefined ? { bio: user.bio } : {}),
    ...(user.links !== undefined ? { links: user.links } : {}),
    ...(user.avatarUrl !== undefined ? { avatarUrl: user.avatarUrl } : {}),
    ...(user.deactivatedAt !== undefined ? { deactivatedAt: user.deactivatedAt } : {}),
    twoFactorEnabled: user.twoFactorEnabled,
    ...(user.hasLocalPassword !== undefined ? { hasLocalPassword: user.hasLocalPassword } : {}),
  };
}

function avatarUrl(userId: string, avatarKey: string | null): string | null {
  return avatarKey ? `/api/v1/avatars/${userId}?v=${encodeURIComponent(avatarKey)}` : null;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
