import { z } from 'zod';
import { codeforcesHandleSchema } from '../../utils/codeforces-handle.schema';
import { AI_PROVIDER_IDS } from '../ai/model-catalog';

export const createAnalysisSchema = z.strictObject({
  codeforcesUsername: codeforcesHandleSchema.optional(),
  aiProvider: z.enum(AI_PROVIDER_IDS).optional(),
  aiModel: z.string().trim().min(1).max(128).optional(),
}).superRefine((value, context) => {
  if ((value.aiProvider === undefined) !== (value.aiModel === undefined)) {
    context.addIssue({
      code: 'custom',
      path: ['aiModel'],
      message: 'aiProvider and aiModel must be provided together.',
    });
  }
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
