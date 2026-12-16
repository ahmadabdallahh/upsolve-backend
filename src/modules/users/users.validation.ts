import { z } from 'zod';
import { usernameSchema } from '../../utils/username.schema';
import { codeforcesHandleSchema } from '../../utils/codeforces-handle.schema';

export const updateProfileSchema = z.strictObject({
  username: usernameSchema.optional(),
  codeforcesHandle: codeforcesHandleSchema.nullable().optional(),
}).refine((input) => input.username !== undefined || input.codeforcesHandle !== undefined, {
  message: 'Provide at least one profile field.',
});
