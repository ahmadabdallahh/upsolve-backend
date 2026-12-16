import { z } from 'zod';

const observation = z.strictObject({
  metricPath: z.string().trim().min(1).max(128),
  observation: z.string().trim().min(1).max(400),
});

export const performanceOutputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(500),
  observations: z.array(observation).max(8),
});
