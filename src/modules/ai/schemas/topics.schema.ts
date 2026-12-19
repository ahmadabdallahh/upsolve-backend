import { z } from 'zod';
import { plainTextSchema } from './plain-text.schema';

export const topicsOutputSchema = z.strictObject({
  summary: plainTextSchema(500),
  insights: z.array(z.strictObject({
    tag: plainTextSchema(64),
    classification: z.enum(['strength', 'growth_area', 'mixed', 'insufficient_data']),
    explanation: plainTextSchema(400),
  })).max(8),
}).superRefine((output, context) => {
  const seen = new Set<string>();
  output.insights.forEach((insight, index) => {
    if (seen.has(insight.tag)) {
      context.addIssue({
        code: 'custom',
        path: ['insights', index, 'tag'],
        message: 'Insight tags must be unique.',
      });
    }
    seen.add(insight.tag);
  });
});
