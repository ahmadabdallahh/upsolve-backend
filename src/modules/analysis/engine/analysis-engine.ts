import type { NormalizedProfile } from '../../codeforces/normalizer';
import type { AnalysisEngineInput, DeterministicAnalysis } from './analysis.types';
import { calculateActivity } from './activity-statistics';
import {
  calculateDifficulty,
  calculatePerformance,
  calculateSignals,
  calculateTopics,
} from './problem-statistics';
import { calculateLanguages, sortRatingProgression } from './profile-statistics';
import { indexProblems, uniqueSubmissions } from './problem-index';
import { calculateTopicStrength } from './topic-strength';
import { deterministicAnalysisSchema } from './schemas/deterministic-analysis.schema';

export class DeterministicAnalysisEngine {
  analyze(input: AnalysisEngineInput): DeterministicAnalysis {
    const submissions = uniqueSubmissions(input.submissions);
    const problems = indexProblems(submissions);
    const topicStatistics = calculateTopics(submissions);
    const activity = calculateActivity(submissions, problems.size, countSolved(problems));
    const signals = calculateSignals(topicStatistics, activity.activityMetrics.uniqueProblemSolveRate);
    const topicStrengthMap = calculateTopicStrength(
      topicStatistics,
      signals.strengths,
      signals.weaknesses,
      submissions,
    );

    const report: DeterministicAnalysis = {
      analysisWindow: activity.analysisWindow,
      profile: copyProfile(input.profile),
      activityMetrics: activity.activityMetrics,
      performanceMetrics: calculatePerformance(submissions, problems, input.ratingChanges.length),
      topicStatistics,
      topicStrengthMap,
      difficultyStatistics: calculateDifficulty(problems),
      consistencyMetrics: activity.consistencyMetrics,
      languageStatistics: calculateLanguages(submissions),
      ratingProgression: sortRatingProgression(input.ratingChanges),
      strengths: signals.strengths,
      weaknesses: signals.weaknesses,
    };
    const parsed = deterministicAnalysisSchema.parse(report);
    return { ...parsed, topicStrengthMap };
  }
}

function countSolved(problems: Map<string, { submissions: { verdict: string }[] }>): number {
  return [...problems.values()].filter((problem) =>
    problem.submissions.some(({ verdict }) => verdict === 'accepted')).length;
}

function copyProfile(profile: NormalizedProfile): NormalizedProfile {
  return { ...profile };
}
