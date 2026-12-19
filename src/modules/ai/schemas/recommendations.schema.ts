import { z } from 'zod';
import { plainTextSchema } from './plain-text.schema';

export const MAX_RECOMMENDATION_EVIDENCE_PATHS = 5;

export const recommendationsOutputSchema = z.strictObject({
  items: z.array(z.strictObject({
    title: plainTextSchema(100),
    action: plainTextSchema(300),
    rationale: plainTextSchema(400),
    priority: z.enum(['low', 'medium', 'high']),
    evidenceMetricPaths: z.array(plainTextSchema(128))
      .min(1)
      .max(MAX_RECOMMENDATION_EVIDENCE_PATHS)
      .refine((paths) => new Set(paths).size === paths.length, {
        message: 'evidenceMetricPaths must be unique.',
      }),
  })).max(5),
});
