import { isDeepStrictEqual } from 'node:util';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import type {
  ActivityMetrics,
  ConsistencyMetrics,
  DifficultyStatistic,
  LanguageStatistic,
  PerformanceMetrics,
  TopicStatistic,
} from './engine/analysis.types';

export type CompareDirection = 'up' | 'down' | 'same' | 'unknown';
export type CompareCollectionStatus = 'added' | 'removed' | 'changed' | 'unchanged';

export interface ScalarComparison {
  base: number | null;
  target: number | null;
  delta: number | null;
  direction: CompareDirection;
}

export interface CollectionComparison<T> {
  key: string;
  base: T | null;
  target: T | null;
  status: CompareCollectionStatus;
}

type RatingPoint = AnalysisReportV1['ratingProgression'][number];

export interface ReportComparison {
  scalar: {
    activityMetrics: Record<string, ScalarComparison>;
    performanceMetrics: Record<string, ScalarComparison>;
    consistencyMetrics: Record<string, ScalarComparison>;
  };
  collections: {
    topicStatistics: CollectionComparison<TopicStatistic>[];
    difficultyStatistics: CollectionComparison<DifficultyStatistic>[];
    languageStatistics: CollectionComparison<LanguageStatistic>[];
    ratingProgression: CollectionComparison<RatingPoint>[];
  };
}

export function compareReports(base: AnalysisReportV1, target: AnalysisReportV1): ReportComparison {
  return {
    scalar: {
      activityMetrics: compareMetrics(base.activityMetrics, target.activityMetrics),
      performanceMetrics: compareMetrics(base.performanceMetrics, target.performanceMetrics),
      consistencyMetrics: compareMetrics(base.consistencyMetrics, target.consistencyMetrics),
    },
    collections: {
      topicStatistics: compareCollection(
        base.topicStatistics,
        target.topicStatistics,
        (item) => item.tag,
      ),
      difficultyStatistics: compareCollection(
        base.difficultyStatistics,
        target.difficultyStatistics,
        (item) => item.label,
      ),
      languageStatistics: compareCollection(
        base.languageStatistics,
        target.languageStatistics,
        (item) => item.language,
      ),
      ratingProgression: compareCollection(
        base.ratingProgression,
        target.ratingProgression,
        (item) => String(item.contestId),
      ),
    },
  };
}

function compareMetrics(
  base: ActivityMetrics | PerformanceMetrics | ConsistencyMetrics,
  target: ActivityMetrics | PerformanceMetrics | ConsistencyMetrics,
): Record<string, ScalarComparison> {
  const baseRecord = base as unknown as Record<string, number | null>;
  const targetRecord = target as unknown as Record<string, number | null>;
  const keys = [...new Set([...Object.keys(baseRecord), ...Object.keys(targetRecord)])].sort();
  const result: Record<string, ScalarComparison> = {};
  for (const key of keys) {
    const baseValue = baseRecord[key] ?? null;
    const targetValue = targetRecord[key] ?? null;
    const delta = baseValue === null || targetValue === null ? null : targetValue - baseValue;
    result[key] = {
      base: baseValue,
      target: targetValue,
      delta,
      direction: delta === null ? 'unknown' : delta > 0 ? 'up' : delta < 0 ? 'down' : 'same',
    };
  }
  return result;
}

function compareCollection<T>(
  baseItems: T[],
  targetItems: T[],
  keyOf: (item: T) => string,
): CollectionComparison<T>[] {
  const baseByKey = new Map(baseItems.map((item) => [keyOf(item), item]));
  const targetByKey = new Map(targetItems.map((item) => [keyOf(item), item]));
  const keys = [...new Set([...baseByKey.keys(), ...targetByKey.keys()])].sort();
  return keys.map((key) => {
    const base = baseByKey.get(key) ?? null;
    const target = targetByKey.get(key) ?? null;
    const status: CompareCollectionStatus = base === null
      ? 'added'
      : target === null
        ? 'removed'
        : isDeepStrictEqual(base, target)
          ? 'unchanged'
          : 'changed';
    return { key, base, target, status };
  });
}
