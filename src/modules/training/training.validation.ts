import { z } from 'zod';

export const trainingItemParamsSchema = z.strictObject({
  itemId: z.string().uuid(),
});

export const updateTrainingItemSchema = z.strictObject({
  status: z.enum(['done', 'skipped', 'pending']),
});

export const trainingEmptyQuerySchema = z.strictObject({});
export const trainingEmptyBodySchema = z.strictObject({});
