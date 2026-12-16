import type { UserAccount } from './auth.types';

export interface UserRow {
  id: string;
  username: string;
  email: string;
  is_verified: boolean;
  created_at: Date | string;
  password_hash?: string | null;
}

export function toUserAccount(row: UserRow): UserAccount {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    isVerified: row.is_verified,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString(),
  };
}

export function publicUser(user: UserAccount): UserAccount {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    isVerified: user.isVerified,
    createdAt: user.createdAt,
  };
}
