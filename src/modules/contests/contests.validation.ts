import { z } from 'zod';
import { decodeJsonCursor, encodeJsonCursor } from '../../utils/json-cursor';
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
  return decodeJsonCursor(cursor, contestCursorSchema, 'The contest cursor is invalid.', (value) => ({
    ratingUpdateTimeSeconds: value.ratingUpdateTimeSeconds,
    contestId: value.contestId,
  }));
}

export function encodeCursor(cursor: ContestCursor): string {
  return encodeJsonCursor({
    ratingUpdateTimeSeconds: cursor.ratingUpdateTimeSeconds,
    contestId: cursor.contestId,
  });
}
