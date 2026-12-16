import { z } from 'zod';

export const difficultyOutputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(500),
  insights: z.array(z.strictObject({
    bucket: z.string().trim().min(1).max(32),
    classification: z.enum(['strength', 'growth_area', 'mixed', 'insufficient_data']),
    explanation: z.string().trim().min(1).max(400),
  })).max(8),
});
