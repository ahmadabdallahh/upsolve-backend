export interface UserLinks {
  website: string | null;
  github: string | null;
  linkedin: string | null;
  twitter: string | null;
  codeforces: string | null;
}

export const PROFILE_LINK_KEYS = ['website', 'github', 'linkedin', 'twitter', 'codeforces'] as const;
export type ProfileLinkKey = (typeof PROFILE_LINK_KEYS)[number];

export function normalizeUserLinks(value: unknown): UserLinks {
  const source = isRecord(value) ? value : {};
  const links = {} as UserLinks;
  for (const key of PROFILE_LINK_KEYS) {
    const entry = source[key];
    links[key] = typeof entry === 'string' && entry.trim().length > 0 ? entry.trim() : null;
  }
  return links;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
