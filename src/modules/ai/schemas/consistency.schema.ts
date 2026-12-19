import { z } from 'zod';
import { plainTextSchema } from './plain-text.schema';

export const consistencyOutputSchema = z.strictObject({
  summary: plainTextSchema(500),
  observations: z.array(z.strictObject({
    metricPath: plainTextSchema(128),
    observation: plainTextSchema(400),
  })).max(8),
});
