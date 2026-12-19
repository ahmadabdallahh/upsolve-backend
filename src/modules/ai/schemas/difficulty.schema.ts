import { z } from 'zod';
import { plainTextSchema } from './plain-text.schema';

export const difficultyOutputSchema = z.strictObject({
  summary: plainTextSchema(500),
  insights: z.array(z.strictObject({
    bucket: plainTextSchema(32),
    classification: z.enum(['strength', 'growth_area', 'mixed', 'insufficient_data']),
    explanation: plainTextSchema(400),
  })).max(8),
}).superRefine((output, context) => {
  const seen = new Set<string>();
  output.insights.forEach((insight, index) => {
    if (seen.has(insight.bucket)) {
      context.addIssue({
        code: 'custom',
        path: ['insights', index, 'bucket'],
        message: 'Insight buckets must be unique.',
      });
    }
    seen.add(insight.bucket);
  });
});
