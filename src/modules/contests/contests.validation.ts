import { z } from 'zod';
import { decodeBoundCursor, encodeBoundCursor } from '../../utils/json-cursor';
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

export interface ContestCursor {
  ratingUpdateTimeSeconds: number;
  contestId: number;
}

const contestCursorSchema = z.strictObject({
  ratingUpdateTimeSeconds: z.number().safe().int().nonnegative(),
  contestId: z.number().safe().int().positive(),
  f: z.string().min(1),
});

export function decodeCursor(cursor: string, filters: unknown = null): ContestCursor {
  return decodeBoundCursor<ContestCursor>(cursor, contestCursorSchema, 'The contest cursor is invalid.', (value) => ({
    ratingUpdateTimeSeconds: value.ratingUpdateTimeSeconds,
    contestId: value.contestId,
  }), filters);
}

export function encodeCursor(cursor: ContestCursor, filters: unknown = null): string {
  return encodeBoundCursor({
    ratingUpdateTimeSeconds: cursor.ratingUpdateTimeSeconds,
    contestId: cursor.contestId,
  }, filters);
}
