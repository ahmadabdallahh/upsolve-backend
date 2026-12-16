import { consistencyOutputSchema } from './schemas/consistency.schema';
import { difficultyOutputSchema } from './schemas/difficulty.schema';
import { performanceOutputSchema } from './schemas/performance.schema';
import { recommendationsOutputSchema } from './schemas/recommendations.schema';
import { topicsOutputSchema } from './schemas/topics.schema';

export type AnalysisSectionName =
  | 'performance'
  | 'topics'
  | 'difficulty'
  | 'consistency'
  | 'recommendations';

export const outputSchemas = {
  performance: performanceOutputSchema,
  topics: topicsOutputSchema,
  difficulty: difficultyOutputSchema,
  consistency: consistencyOutputSchema,
  recommendations: recommendationsOutputSchema,
};
