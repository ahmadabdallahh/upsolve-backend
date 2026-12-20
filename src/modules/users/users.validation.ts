import { isIP } from 'node:net';
import { z } from 'zod';
import { usernameSchema } from '../../utils/username.schema';
import { codeforcesHandleSchema } from '../../utils/codeforces-handle.schema';
import { isPrivateIp } from '../../utils/safe-fetch';

const emptyToNull = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? null : value);

const FORBIDDEN_TEXT_CHAR = /[\p{Cc}\p{Cf}]/u;
const FORBIDDEN_TEXT_MESSAGE = 'Must not contain control or bidirectional characters.';

function normalizeHttpLink(value: string): string | null {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (url.username || url.password) return null;
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (hostname === 'localhost' || hostname.endsWith('.localhost')) return null;
    if (isIP(hostname) !== 0 && isPrivateIp(hostname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

const optionalLinkSchema = z.preprocess(
  emptyToNull,
  z.string().trim().max(300).refine(
    (value) => normalizeHttpLink(value) !== null,
    'Link must be an http(s) URL without credentials or private hosts.',
  ).transform((value) => normalizeHttpLink(value) as string).nullable(),
).optional();

const linksSchema = z.strictObject({
  website: optionalLinkSchema,
  github: optionalLinkSchema,
  linkedin: optionalLinkSchema,
  twitter: optionalLinkSchema,
  codeforces: optionalLinkSchema,
});

const displayNameSchema = z.preprocess(
  emptyToNull,
  z.string().trim().min(1).max(80).refine(
    (value) => !FORBIDDEN_TEXT_CHAR.test(value),
    FORBIDDEN_TEXT_MESSAGE,
  ).nullable(),
).optional();

const bioSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
  z.string().trim().max(500).refine(
    (value) => !FORBIDDEN_TEXT_CHAR.test(value),
    FORBIDDEN_TEXT_MESSAGE,
  ).nullable(),
).optional();

export const updateProfileSchema = z.strictObject({
  username: usernameSchema.optional(),
  codeforcesHandle: codeforcesHandleSchema.nullable().optional(),
  displayName: displayNameSchema,
  bio: bioSchema,
  links: linksSchema.optional(),
}).refine(
  (input) => input.username !== undefined
    || input.codeforcesHandle !== undefined
    || input.displayName !== undefined
    || input.bio !== undefined
    || input.links !== undefined,
  { message: 'Provide at least one profile field.' },
);

export const usernameAvailabilityQuerySchema = z.object({
  username: usernameSchema,
});

export const avatarParamsSchema = z.object({ userId: z.string().uuid() });
export const avatarQuerySchema = z.object({
  v: z.string().trim().min(1).max(160),
});
export const sessionIdParamsSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
});
export const activityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().trim().min(1).max(300).optional(),
});
const exportFormatSchema = z.enum(['json', 'csv']).default('json');
const exportPasswordField = z.string().min(1).max(72).optional();

export const exportQuerySchema = z.object({
  format: exportFormatSchema,
  password: exportPasswordField,
  currentPassword: exportPasswordField,
});

export const exportPostQuerySchema = z.object({
  format: exportFormatSchema,
});

export const exportBodySchema = z.strictObject({
  password: exportPasswordField,
  currentPassword: exportPasswordField,
});
