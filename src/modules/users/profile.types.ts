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
  return {
    website: normalizeLink(source.website),
    github: normalizeLink(source.github),
    linkedin: normalizeLink(source.linkedin),
    twitter: normalizeLink(source.twitter),
    codeforces: normalizeLink(source.codeforces),
  };
}

function normalizeLink(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
