import { z } from 'zod';

export const createAnalysisSchema = z.strictObject({
  codeforcesUsername: z.string().trim().min(3).max(24).regex(/^[A-Za-z0-9_-]+$/).optional(),
});

export const idempotencyKeySchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/);

export const listAnalysesQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(256).optional(),
});

export const analysisIdParamsSchema = z.strictObject({
  analysisId: z.string().uuid(),
});

export const exportQuerySchema = z.strictObject({
  format: z.enum(['markdown', 'csv']).default('markdown'),
});

export const shareTokenParamsSchema = z.strictObject({
  token: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
});
