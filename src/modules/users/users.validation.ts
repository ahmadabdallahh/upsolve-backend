import { z } from 'zod';
import { usernameSchema } from '../../utils/username.schema';
import { codeforcesHandleSchema } from '../../utils/codeforces-handle.schema';
import { PROFILE_LINK_KEYS } from './profile.types';

const emptyToNull = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? null : value);

const optionalLinkSchema = z.preprocess(
  emptyToNull,
  z.string().trim().max(300).url().refine((value) => {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol);
  }, 'Link must be an http(s) URL.').nullable(),
).optional();

const linksSchema = z.strictObject(
  Object.fromEntries(PROFILE_LINK_KEYS.map((key) => [key, optionalLinkSchema])) as Record<
    (typeof PROFILE_LINK_KEYS)[number],
    typeof optionalLinkSchema
  >,
);

const displayNameSchema = z.preprocess(
  emptyToNull,
  z.string().trim().min(1).max(80).nullable(),
).optional();

const bioSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
  z.string().trim().max(500).nullable(),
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
export const sessionIdParamsSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
});
export const activityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().trim().min(1).max(300).optional(),
});
export const exportQuerySchema = z.object({
  format: z.enum(['json', 'csv']).default('json'),
});
