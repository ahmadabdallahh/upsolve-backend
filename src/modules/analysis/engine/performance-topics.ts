import type { NormalizedSubmission } from '../../codeforces/normalizer';
import type { PerformanceMetrics, TopicStatistic } from './analysis.types';
import { compareCodePoints } from './compare';
import { mean, median, ratio } from './numeric';
import type { ProblemRecord } from './problem-index';

export function calculatePerformance(
  submissions: NormalizedSubmission[],
  problems: Map<string, ProblemRecord>,
  contestCount: number,
): PerformanceMetrics {
  const attemptsPerSolvedProblem: number[] = [];
  const durations: number[] = [];

  for (const problem of problems.values()) {
    let firstAttempt: number | null = null;
    for (const [index, current] of problem.submissions.entries()) {
      firstAttempt ??= current.creationTimeSeconds;
      if (current.verdict !== 'accepted') continue;
      attemptsPerSolvedProblem.push(index + 1);
      durations.push(current.creationTimeSeconds - firstAttempt);
      break;
    }
  }

  return {
    averageAcceptedAttemptsPerSolvedProblem: mean(attemptsPerSolvedProblem),
    medianAcceptedAttemptsPerSolvedProblem: median(attemptsPerSolvedProblem),
    averageSolveDurationSeconds: mean(durations),
    contestCount,
  };
}

export function calculateTopics(submissions: NormalizedSubmission[]): TopicStatistic[] {
  const byTag = new Map<string, {
    submissionCount: number;
    acceptedSubmissionCount: number;
    attempted: Set<string>;
    solved: Set<string>;
  }>();

  for (const submission of submissions) {
    for (const tag of submission.tags) {
      const topic = byTag.get(tag) ?? {
        submissionCount: 0,
        acceptedSubmissionCount: 0,
        attempted: new Set<string>(),
        solved: new Set<string>(),
      };
      topic.submissionCount += 1;
      if (submission.problemIdentity) topic.attempted.add(submission.problemIdentity);
      if (submission.verdict === 'accepted') {
        topic.acceptedSubmissionCount += 1;
        if (submission.problemIdentity) topic.solved.add(submission.problemIdentity);
      }
      byTag.set(tag, topic);
    }
  }

  return [...byTag.entries()].sort(([left], [right]) => compareCodePoints(left, right)).map(([tag, stats]) => ({
    tag,
    submissionCount: stats.submissionCount,
    acceptedSubmissionCount: stats.acceptedSubmissionCount,
    uniqueProblemsAttempted: stats.attempted.size,
    uniqueProblemsSolved: stats.solved.size,
    solveRate: ratio(stats.solved.size, stats.attempted.size),
  }));
}
