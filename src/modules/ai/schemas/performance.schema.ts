import { z } from 'zod';
import { plainTextSchema } from './plain-text.schema';

const observation = z.strictObject({
  metricPath: plainTextSchema(128),
  observation: plainTextSchema(400),
});

export const performanceOutputSchema = z.strictObject({
  summary: plainTextSchema(500),
  observations: z.array(observation).max(8),
});
