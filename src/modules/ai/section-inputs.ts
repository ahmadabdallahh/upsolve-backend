import type { DeterministicAnalysis } from '../analysis/engine/analysis.types';
import type { SectionInputs } from './ai.types';

export function createSectionInputs(analysis: DeterministicAnalysis): SectionInputs {
  return {
    performance: {
      activityMetrics: analysis.activityMetrics,
      performanceMetrics: analysis.performanceMetrics,
    },
    topics: {
      topicStatistics: analysis.topicStatistics,
      strengths: analysis.strengths,
      weaknesses: analysis.weaknesses,
      overallSolveRate: analysis.activityMetrics.uniqueProblemSolveRate,
    },
    difficulty: {
      difficultyStatistics: analysis.difficultyStatistics,
      overallSolveRate: analysis.activityMetrics.uniqueProblemSolveRate,
    },
    consistency: {
      analysisWindow: analysis.analysisWindow,
      consistencyMetrics: analysis.consistencyMetrics,
    },
    recommendations: {
      activityMetrics: analysis.activityMetrics,
      performanceMetrics: analysis.performanceMetrics,
      topicStatistics: analysis.topicStatistics,
      difficultyStatistics: analysis.difficultyStatistics,
      consistencyMetrics: analysis.consistencyMetrics,
      strengths: analysis.strengths,
      weaknesses: analysis.weaknesses,
    },
  };
}
