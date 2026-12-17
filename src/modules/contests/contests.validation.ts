import { z } from 'zod';
import { codeforcesHandleSchema } from '../../utils/codeforces-handle.schema';

const handleQuerySchema = codeforcesHandleSchema.optional();

export const listContestsQuerySchema = z.strictObject({
  handle: handleQuerySchema,
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(256).optional(),
});

export const contestDetailQuerySchema = z.strictObject({
  handle: handleQuerySchema,
});

export const contestParamsSchema = z.strictObject({
  contestId: z.coerce.number().safe().int().positive(),
});
