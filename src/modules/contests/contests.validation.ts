import { z } from 'zod';
import { HttpError } from '../../utils/application-error';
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

export const contestCursorSchema = z.strictObject({
  ratingUpdateTimeSeconds: z.number().safe().int().nonnegative(),
  contestId: z.number().safe().int().positive(),
});

export type ContestCursor = z.infer<typeof contestCursorSchema>;

export function decodeCursor(cursor: string): ContestCursor {
  try {
    const json = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = contestCursorSchema.safeParse(JSON.parse(json));
    if (!parsed.success || Buffer.from(json).toString('base64url') !== cursor) {
      throw new Error('Invalid cursor.');
    }
    return parsed.data;
  } catch {
    throw new HttpError(422, 'VALIDATION_ERROR', 'The contest cursor is invalid.');
  }
}

export function encodeCursor(cursor: ContestCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}
