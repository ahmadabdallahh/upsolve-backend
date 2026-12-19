import type { SectionInputs } from './ai.types';
import type { AnalysisSectionName } from './section-schemas';
import { validateRecommendations } from './recommendations.validator';
import { isRecord } from './section-reference.utils';
import { isPlainAiText } from './schemas/plain-text.schema';
import { MAX_RECOMMENDATION_EVIDENCE_PATHS } from './schemas/recommendations.schema';

export function areSectionReferencesValid<K extends AnalysisSectionName>(
  section: K,
  output: unknown,
  input: SectionInputs[K],
): boolean {
  if (!isRecord(output)) return false;
  return sectionValidators[section](output, input);
}

const sectionValidators: {
  [K in AnalysisSectionName]: (output: Record<string, unknown>, input: SectionInputs[K]) => boolean;
} = {
  performance: (output, input) => validateMetricReferences(
    output,
    input,
    input.activityMetrics.submissionCount > 0 || input.performanceMetrics.contestCount > 0,
  ),
  consistency: (output, input) => validateMetricReferences(
    output,
    input,
    input.consistencyMetrics.observedDays > 0,
  ),
  topics: validateTopicReferences,
  difficulty: validateDifficultyReferences,
  recommendations: validateRecommendations,
};

function validateMetricReferences(
  output: Record<string, unknown>,
  input: object,
  hasData: boolean,
): boolean {
  const observations = output.observations;
  if (!Array.isArray(observations)) return false;
  if (hasData && observations.length === 0) return false;
  const allowed = new Set<string>();
  for (const [group, values] of Object.entries(input)) {
    if (isRecord(values)) {
      for (const key of Object.keys(values)) allowed.add(`${group}.${key}`);
    }
  }
  return typeof output.summary === 'string'
    && isPlainAiText(output.summary)
    && observations.every((item) => isRecord(item)
      && typeof item.metricPath === 'string' && allowed.has(item.metricPath)
      && typeof item.observation === 'string' && isPlainAiText(item.observation));
}

function validateDifficultyReferences(
  output: Record<string, unknown>,
  input: SectionInputs['difficulty'],
): boolean {
  const labels = new Set(input.difficultyStatistics.map(({ label }) => label));
  if (!Array.isArray(output.insights) || (labels.size > 0 && output.insights.length === 0)) return false;
  if (typeof output.summary !== 'string' || !isPlainAiText(output.summary)) return false;
  const seen = new Set<string>();
  return output.insights.every((item) => {
    if (!isRecord(item) || typeof item.bucket !== 'string' || !labels.has(item.bucket)) return false;
    if (seen.has(item.bucket)) return false;
    seen.add(item.bucket);
    return typeof item.explanation === 'string' && isPlainAiText(item.explanation);
  });
}

function validateTopicReferences(
  output: Record<string, unknown>,
  input: SectionInputs['topics'],
): boolean {
  const statistics = new Map(input.topicStatistics.map((topic) => [topic.tag, topic]));
  const strengths = new Set(input.strengths.map(({ tag }) => tag));
  const weaknesses = new Set(input.weaknesses.map(({ tag }) => tag));
  if (!Array.isArray(output.insights)) return false;
  const hasEvidence = input.overallSolveRate !== null
    && input.topicStatistics.some(({ uniqueProblemsAttempted }) => uniqueProblemsAttempted >= 5);
  if (hasEvidence && output.insights.length === 0) return false;
  if (typeof output.summary !== 'string' || !isPlainAiText(output.summary)) return false;
  const seen = new Set<string>();

  return output.insights.every((insight) => {
    if (!isRecord(insight) || typeof insight.tag !== 'string' || !isPlainAiText(insight.tag)) return false;
    if (seen.has(insight.tag)) return false;
    seen.add(insight.tag);
    const statistic = statistics.get(insight.tag);
    if (!statistic) return false;
    if (typeof insight.explanation !== 'string' || !isPlainAiText(insight.explanation)) return false;
    if (strengths.has(insight.tag)) return insight.classification === 'strength';
    if (weaknesses.has(insight.tag)) return insight.classification === 'growth_area';
    if (insight.classification === 'strength' || insight.classification === 'growth_area') return false;
    if (insight.classification === 'insufficient_data') {
      return statistic.uniqueProblemsAttempted < 5 || input.overallSolveRate === null;
    }
    return true;
  });
}
