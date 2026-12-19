import { Type } from '@google/genai';
import type { Schema } from '@google/genai';
import type { AnalysisSectionName } from './section-schemas';
import { MAX_RECOMMENDATION_EVIDENCE_PATHS } from './schemas/recommendations.schema';

const string = { type: Type.STRING } satisfies Schema;
const boundedString = (minLength: number, maxLength: number): Schema => ({
  ...string,
  minLength: String(minLength),
  maxLength: String(maxLength),
});
const observation = {
  type: Type.OBJECT,
  properties: {
    metricPath: boundedString(1, 128),
    observation: boundedString(1, 400),
  },
  required: ['metricPath', 'observation'],
} satisfies Schema;
const insight = (key: 'tag' | 'bucket'): Schema => ({
  type: Type.OBJECT,
  properties: {
    [key]: boundedString(1, key === 'tag' ? 64 : 32),
    classification: { type: Type.STRING, enum: ['strength', 'growth_area', 'mixed', 'insufficient_data'] },
    explanation: boundedString(1, 400),
  },
  required: [key, 'classification', 'explanation'],
});
const section = (itemKey: string, itemSchema: Schema, maxItems: string): Schema => ({
  type: Type.OBJECT,
  properties: {
    ...(itemKey === 'items' ? {} : { summary: boundedString(1, 500) }),
    [itemKey]: { type: Type.ARRAY, items: itemSchema, maxItems },
  },
  required: itemKey === 'items' ? ['items'] : ['summary', itemKey],
});

export const googleOutputSchemas = {
  performance: section('observations', observation, '8'),
  topics: section('insights', insight('tag'), '8'),
  difficulty: section('insights', insight('bucket'), '8'),
  consistency: section('observations', observation, '8'),
  recommendations: {
    type: Type.OBJECT,
    properties: {
      items: {
        type: Type.ARRAY,
        maxItems: '5',
        items: {
          type: Type.OBJECT,
          properties: {
            title: boundedString(1, 100),
            action: boundedString(1, 300),
            rationale: boundedString(1, 400),
            priority: { type: Type.STRING, enum: ['low', 'medium', 'high'] },
            evidenceMetricPaths: {
              type: Type.ARRAY,
              items: boundedString(1, 128),
              minItems: '1',
              maxItems: String(MAX_RECOMMENDATION_EVIDENCE_PATHS),
            },
          },
          required: ['title', 'action', 'rationale', 'priority', 'evidenceMetricPaths'],
        },
      },
    },
    required: ['items'],
  },
} satisfies Record<AnalysisSectionName, Schema>;
