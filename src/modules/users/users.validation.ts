import { z } from 'zod';
import { usernameSchema } from '../../utils/username.schema';

export const codeforcesHandleSchema = z
  .string()
  .trim()
  .min(3)
  .max(24)
  .regex(/^[A-Za-z0-9_-]+$/);

export const updateProfileSchema = z.strictObject({
  username: usernameSchema.optional(),
  codeforcesHandle: codeforcesHandleSchema.nullable().optional(),
}).refine((input) => input.username !== undefined || input.codeforcesHandle !== undefined, {
  message: 'Provide at least one profile field.',
});
