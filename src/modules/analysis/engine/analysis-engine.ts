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
import {
  indexProblems,
  indexProblemsAsync,
  uniqueSubmissions,
  uniqueSubmissionsAsync,
  yieldToEventLoop,
  type ChunkedAnalysisOptions,
} from './problem-index';
import { calculateTopicStrength } from './topic-strength';
import { deterministicAnalysisSchema } from './schemas/deterministic-analysis.schema';

export type AnalyzeAsyncOptions = ChunkedAnalysisOptions;

export class DeterministicAnalysisEngine {
  analyze(input: AnalysisEngineInput): DeterministicAnalysis {
    const submissions = uniqueSubmissions(input.submissions);
    const problems = indexProblems(submissions);
    const topicStatistics = calculateTopics(submissions);
    const activity = calculateActivity(submissions, problems.size, countSolved(problems));
    const signals = calculateSignals(
      topicStatistics,
      activity.activityMetrics.uniqueProblemSolveRate,
      activity.activityMetrics.uniqueProblemsAttempted,
    );
    const topicStrengthMap = calculateTopicStrength(
      topicStatistics,
      signals.strengths,
      signals.weaknesses,
      submissions,
    );
    return assembleReport(input, submissions, problems, topicStatistics, activity, signals, topicStrengthMap);
  }

  async analyzeAsync(
    input: AnalysisEngineInput,
    options: AnalyzeAsyncOptions = {},
  ): Promise<DeterministicAnalysis> {
    const yieldFn = options.yieldFn ?? yieldToEventLoop;
    options.signal?.throwIfAborted();
    const submissions = await uniqueSubmissionsAsync(input.submissions, options);
    await yieldFn();
    options.signal?.throwIfAborted();
    const problems = await indexProblemsAsync(submissions, options);
    await yieldFn();
    options.signal?.throwIfAborted();
    const topicStatistics = calculateTopics(submissions);
    await yieldFn();
    options.signal?.throwIfAborted();
    const activity = calculateActivity(submissions, problems.size, countSolved(problems));
    await yieldFn();
    options.signal?.throwIfAborted();
    const signals = calculateSignals(
      topicStatistics,
      activity.activityMetrics.uniqueProblemSolveRate,
      activity.activityMetrics.uniqueProblemsAttempted,
    );
    const topicStrengthMap = calculateTopicStrength(
      topicStatistics,
      signals.strengths,
      signals.weaknesses,
      submissions,
    );
    await yieldFn();
    options.signal?.throwIfAborted();
    return assembleReport(input, submissions, problems, topicStatistics, activity, signals, topicStrengthMap);
  }
}

function assembleReport(
  input: AnalysisEngineInput,
  submissions: import('../../codeforces/normalizer').NormalizedSubmission[],
  problems: Map<string, import('./problem-index').ProblemRecord>,
  topicStatistics: DeterministicAnalysis['topicStatistics'],
  activity: ReturnType<typeof calculateActivity>,
  signals: ReturnType<typeof calculateSignals>,
  topicStrengthMap: DeterministicAnalysis['topicStrengthMap'],
): DeterministicAnalysis {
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
  return parsed;
}

function countSolved(problems: Map<string, { submissions: { verdict: string }[] }>): number {
  return [...problems.values()].filter((problem) =>
    problem.submissions.some(({ verdict }) => verdict === 'accepted')).length;
}

function copyProfile(profile: NormalizedProfile): NormalizedProfile {
  return { ...profile };
}
