import { z } from 'zod';
import { createSectionInputs } from '../../../ai/section-inputs';
import { areSectionReferencesValid } from '../../../ai/section-reference.validator';
import { AI_REPORT_PROVIDERS } from '../../../ai/model-catalog';
import { outputSchemas } from '../../../ai/section-schemas';
import { deterministicAnalysisFieldsSchema, deterministicAnalysisSchema } from './deterministic-analysis.schema';
import { analysisSelectionSchema } from '../../analysis.selection';

const timestamp = z.string().datetime({ offset: true });

const metadataSchema = z.strictObject({
  analysisId: z.string().uuid(),
  generatedAt: timestamp,
  analysisWindow: z.strictObject({
    startAt: timestamp.nullable(),
    endAt: timestamp.nullable(),
  }),
  source: z.strictObject({
    provider: z.literal('codeforces'),
    handle: z.string().trim().min(1),
    submissionsFetched: z.number().safe().int().nonnegative(),
    ratingChangesFetched: z.number().safe().int().nonnegative(),
  }),
  metricVersion: z.literal('1.0.0'),
  selection: analysisSelectionSchema.optional(),
  ai: z.strictObject({
    provider: z.enum(AI_REPORT_PROVIDERS),
    model: z.string().trim().min(1),
    promptVersion: z.literal('1.1.0'),
  }),
});

const recommendedProblemSchema = z.strictObject({
  contestId: z.number().safe().int().positive(),
  problemIndex: z.string().trim().min(1),
  problemIdentity: z.string().trim().min(1),
  title: z.string().trim().min(1),
  rating: z.number().safe().int().positive().nullable(),
  tags: z.array(z.string().trim().min(1)).max(20),
  reason: z.string().trim().min(1).max(400),
  url: z.string().url(),
});

const analysisReportFieldsSchema = z.strictObject({
  schemaVersion: z.literal('1.0.0'),
  metadata: metadataSchema,
  ...deterministicAnalysisFieldsSchema.shape,
  recommendedProblems: z.array(recommendedProblemSchema).max(10).optional(),
  interpretations: z.strictObject({
    performance: outputSchemas.performance,
    topics: outputSchemas.topics,
    difficulty: outputSchemas.difficulty,
    consistency: outputSchemas.consistency,
    recommendations: outputSchemas.recommendations,
  }),
});

export const analysisReportV1Schema = analysisReportFieldsSchema.superRefine((report, context) => {
  if (report.profile.handle.toLowerCase() !== report.metadata.source.handle.toLowerCase()) {
    context.addIssue({
      code: 'custom',
      path: ['metadata', 'source', 'handle'],
      message: 'Report profile and source handles must match.',
    });
  }
  if (report.metadata.analysisWindow.startAt !== report.analysisWindow.startAt
    || report.metadata.analysisWindow.endAt !== report.analysisWindow.endAt) {
    context.addIssue({
      code: 'custom',
      path: ['metadata', 'analysisWindow'],
      message: 'Metadata and deterministic analysis windows must match.',
    });
  }

  const deterministic = deterministicAnalysisSchema.safeParse(pickDeterministic(report));
  if (!deterministic.success) {
    for (const issue of deterministic.error.issues) {
      context.addIssue({
        code: 'custom',
        path: issue.path,
        message: issue.message,
      });
    }
  } else {
    const sectionInputs = createSectionInputs(deterministic.data);
    for (const section of ['performance', 'topics', 'difficulty', 'consistency', 'recommendations'] as const) {
      if (!areSectionReferencesValid(section, report.interpretations[section], sectionInputs[section])) {
        context.addIssue({
          code: 'custom',
          path: ['interpretations', section],
          message: 'AI output references data not present in the deterministic analysis.',
        });
      }
    }
  }
});

function pickDeterministic(
  report: z.infer<typeof analysisReportFieldsSchema>,
): z.infer<typeof deterministicAnalysisFieldsSchema> {
  const {
    analysisWindow,
    profile,
    activityMetrics,
    performanceMetrics,
    topicStatistics,
    topicStrengthMap,
    difficultyStatistics,
    consistencyMetrics,
    languageStatistics,
    ratingProgression,
    strengths,
    weaknesses,
  } = report;
  return {
    analysisWindow,
    profile,
    activityMetrics,
    performanceMetrics,
    topicStatistics,
    topicStrengthMap,
    difficultyStatistics,
    consistencyMetrics,
    languageStatistics,
    ratingProgression,
    strengths,
    weaknesses,
  };
}

export type AnalysisReportV1 = z.infer<typeof analysisReportV1Schema>;
