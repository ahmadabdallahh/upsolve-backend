import type { UserRole } from '../rbac/rbac.types';

export interface UserLinks {
  website: string | null;
  github: string | null;
  linkedin: string | null;
  twitter: string | null;
  codeforces: string | null;
}

export const PROFILE_LINK_KEYS = ['website', 'github', 'linkedin', 'twitter', 'codeforces'] as const;
export type ProfileLinkKey = (typeof PROFILE_LINK_KEYS)[number];

export interface BasicProfileRow {
  id: string;
  username: string;
  role?: UserRole;
  codeforces_handle?: string | null;
  is_verified: boolean;
  created_at: Date | string;
  display_name?: string | null;
  bio?: string | null;
  links?: unknown;
  avatar_key?: string | null;
}

export interface BasicUserProfile {
  id: string;
  username: string;
  role: UserRole;
  codeforcesHandle: string | null;
  isVerified: boolean;
  createdAt: string;
  displayName: string | null;
  bio: string | null;
  links: UserLinks;
  avatarUrl: string | null;
}

export function normalizeUserLinks(value: unknown): UserLinks {
  const source = isRecord(value) ? value : {};
  return {
    website: normalizeLink(source.website),
    github: normalizeLink(source.github),
    linkedin: normalizeLink(source.linkedin),
    twitter: normalizeLink(source.twitter),
    codeforces: normalizeLink(source.codeforces),
  };
}

export function toBasicUserProfile(row: BasicProfileRow): BasicUserProfile {
  return {
    id: row.id,
    username: row.username,
    role: row.role ?? 'user',
    codeforcesHandle: row.codeforces_handle ?? null,
    isVerified: row.is_verified,
    createdAt: toIso(row.created_at),
    displayName: row.display_name ?? null,
    bio: row.bio ?? null,
    links: normalizeUserLinks(row.links),
    avatarUrl: row.avatar_key
      ? `/api/v1/avatars/${row.id}?v=${encodeURIComponent(row.avatar_key)}`
      : null,
  };
}

function normalizeLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : trimmed;
  } catch {
    return trimmed;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
