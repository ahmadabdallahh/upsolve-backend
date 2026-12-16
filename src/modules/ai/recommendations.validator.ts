import type { SectionInputs } from './ai.types';
import { isRecord } from './section-reference.utils';

type RecommendationContext = {
  allowed: Set<string>;
  topicPath: Map<string, SectionInputs['recommendations']['weaknesses'][number]>;
  difficultyPath: Map<string, SectionInputs['recommendations']['difficultyStatistics'][number]>;
  overallRate: number | null;
};

export function validateRecommendations(
  output: Record<string, unknown>,
  input: SectionInputs['recommendations'],
): boolean {
  if (!Array.isArray(output.items)) return false;
  const hasSupportedEvidence = hasSupportedRecommendationEvidence(input);
  if (!hasSupportedEvidence && output.items.length > 0) return false;
  if (hasSupportedEvidence && output.items.length === 0) return false;
  const context = buildRecommendationContext(input);
  return output.items.every((item) => isRecommendationValid(item, context));
}

function hasSupportedRecommendationEvidence(input: SectionInputs['recommendations']): boolean {
  const overallRate = input.activityMetrics.uniqueProblemSolveRate;
  return input.weaknesses.length > 0
    || (overallRate !== null && input.difficultyStatistics.some((bucket) =>
      bucket.attemptedProblems >= 5 && bucket.solveRate !== null && bucket.solveRate < overallRate));
}

function buildRecommendationContext(input: SectionInputs['recommendations']): RecommendationContext {
  const allowed = new Set<string>();
  const topicPath = new Map<string, SectionInputs['recommendations']['weaknesses'][number]>();
  const difficultyPath = new Map<string, SectionInputs['recommendations']['difficultyStatistics'][number]>();
  addMetricPaths(allowed, input.activityMetrics, 'activityMetrics');
  addMetricPaths(allowed, input.performanceMetrics, 'performanceMetrics');
  addMetricPaths(allowed, input.consistencyMetrics, 'consistencyMetrics');
  for (const topic of input.topicStatistics) {
    const path = `topicStatistics[${topic.tag}].solveRate`;
    allowed.add(path);
    const weakness = input.weaknesses.find(({ tag }) => tag === topic.tag);
    if (weakness) topicPath.set(path, weakness);
  }
  for (const bucket of input.difficultyStatistics) {
    const path = `difficultyStatistics[${bucket.label}].solveRate`;
    allowed.add(path);
    difficultyPath.set(path, bucket);
  }
  return {
    allowed,
    topicPath,
    difficultyPath,
    overallRate: input.activityMetrics.uniqueProblemSolveRate,
  };
}

function isRecommendationValid(item: unknown, context: RecommendationContext): boolean {
  if (!isRecord(item) || !Array.isArray(item.evidenceMetricPaths)) return false;
  const paths = item.evidenceMetricPaths;
  if (!paths.every((path) => typeof path === 'string' && context.allowed.has(path))) return false;
  if (item.priority === 'high') return hasHighPrioritySupport(paths, context.topicPath);
  if (item.priority === 'medium') return hasMediumPrioritySupport(paths, context);
  return item.priority === 'low';
}

function hasHighPrioritySupport(
  paths: unknown[],
  topicPath: RecommendationContext['topicPath'],
): boolean {
  return paths.some((path) => {
    if (typeof path !== 'string') return false;
    const weakness = topicPath.get(path);
    return weakness !== undefined
      && weakness.evidence.attemptedProblems >= 10
      && weakness.evidence.differenceFromOverall !== null
      && weakness.evidence.differenceFromOverall <= -0.25;
  });
}

function hasMediumPrioritySupport(paths: unknown[], context: RecommendationContext): boolean {
  return paths.some((path) => {
    if (typeof path !== 'string') return false;
    if (context.topicPath.has(path)) return true;
    const bucket = context.difficultyPath.get(path);
    return bucket !== undefined
      && bucket.attemptedProblems >= 5
      && bucket.solveRate !== null
      && context.overallRate !== null
      && bucket.solveRate < context.overallRate;
  });
}

function addMetricPaths(allowed: Set<string>, values: object, group: string): void {
  for (const key of Object.keys(values)) allowed.add(`${group}.${key}`);
}
