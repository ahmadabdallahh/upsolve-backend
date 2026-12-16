import { z } from 'zod';

export const recommendationsOutputSchema = z.strictObject({
  items: z.array(z.strictObject({
    title: z.string().trim().min(1).max(100),
    action: z.string().trim().min(1).max(300),
    rationale: z.string().trim().min(1).max(400),
    priority: z.enum(['low', 'medium', 'high']),
    evidenceMetricPaths: z.array(z.string().trim().min(1).max(128)).min(1),
  })).max(5),
});
