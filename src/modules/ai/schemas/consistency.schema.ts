import { z } from 'zod';

export const consistencyOutputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(500),
  observations: z.array(z.strictObject({
    metricPath: z.string().trim().min(1).max(128),
    observation: z.string().trim().min(1).max(400),
  })).max(8),
});
