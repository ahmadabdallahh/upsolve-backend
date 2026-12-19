import type { NormalizedRatingChange, NormalizedSubmission } from '../../codeforces/normalizer';
import type { LanguageStatistic } from './analysis.types';
import { compareCodePoints } from './compare';
import { ratio } from './numeric';

export function calculateLanguages(submissions: NormalizedSubmission[]): LanguageStatistic[] {
  const byLanguage = new Map<string, {
    submissionCount: number;
    acceptedSubmissionCount: number;
    solvedProblems: Set<string>;
  }>();

  for (const submission of submissions) {
    if (!submission.language) continue;
    const stats = byLanguage.get(submission.language) ?? {
      submissionCount: 0,
      acceptedSubmissionCount: 0,
      solvedProblems: new Set<string>(),
    };
    stats.submissionCount += 1;
    if (submission.verdict === 'accepted') {
      stats.acceptedSubmissionCount += 1;
      if (submission.problemIdentity) stats.solvedProblems.add(submission.problemIdentity);
    }
    byLanguage.set(submission.language, stats);
  }

  return [...byLanguage.entries()].sort(([left], [right]) => compareCodePoints(left, right))
    .map(([language, stats]) => ({
      language,
      submissionCount: stats.submissionCount,
      acceptedSubmissionCount: stats.acceptedSubmissionCount,
      uniqueProblemsSolved: stats.solvedProblems.size,
      submissionAcceptanceRate: ratio(stats.acceptedSubmissionCount, stats.submissionCount),
    }));
}

export function sortRatingProgression(
  changes: NormalizedRatingChange[],
): Omit<NormalizedRatingChange, 'rank' | 'ratingUpdateTimeSeconds'>[] {
  return [...changes]
    .sort((left, right) => left.ratingUpdateTimeSeconds - right.ratingUpdateTimeSeconds
      || left.contestId - right.contestId)
    .map(({ contestId, contestName, date, ratingBefore, ratingAfter, change }) => ({
      contestId,
      contestName,
      date,
      ratingBefore,
      ratingAfter,
      change,
    }));
}
