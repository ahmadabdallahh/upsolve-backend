import { selectRecommendedProblems } from '../../modules/recommendations/recommendation.selector';
import type { RecommendedProblem } from '../../modules/recommendations/recommendation.selector';
import type { DeterministicAnalysis } from '../../modules/analysis/engine/analysis.types';
import type {
  NormalizedProblem,
  NormalizedProfile,
  NormalizedSubmission,
} from '../../modules/codeforces/normalizer';

const profile: NormalizedProfile = {
  handle: 'tourist',
  rank: null,
  maxRank: null,
  rating: 1500,
  maxRating: 1800,
  contribution: null,
  friendOfCount: null,
  registrationTimeSeconds: null,
};

function deterministic(overrides: Partial<DeterministicAnalysis> = {}): DeterministicAnalysis {
  return {
    analysisWindow: { startAt: null, endAt: null },
    profile,
    activityMetrics: {
      submissionCount: 0,
      acceptedSubmissionCount: 0,
      failedSubmissionCount: 0,
      unjudgedSubmissionCount: 0,
      nonAcceptedSubmissionCount: 0,
      uniqueProblemsAttempted: 0,
      uniqueProblemsSolved: 0,
      activeDays: 0,
      observedDays: 0,
      submissionAcceptanceRate: null,
      uniqueProblemSolveRate: null,
    },
    performanceMetrics: {
      averageAcceptedAttemptsPerSolvedProblem: null,
      medianAcceptedAttemptsPerSolvedProblem: null,
      averageSolveDurationSeconds: null,
      contestCount: 0,
    },
    topicStatistics: [],
    difficultyStatistics: [],
    consistencyMetrics: {
      activeDays: 0,
      observedDays: 0,
      longestActiveStreakDays: 0,
      activeDayRatio: null,
      averageSubmissionsPerActiveDay: null,
      medianDaysBetweenActiveDays: null,
    },
    languageStatistics: [],
    ratingProgression: [],
    strengths: [],
    weaknesses: [],
    ...overrides,
  };
}

function problem(overrides: Partial<NormalizedProblem> & { identity: string }): NormalizedProblem {
  const [contestId, index] = overrides.identity.split(':');
  return {
    contestId: Number(contestId),
    index: index ?? 'A',
    title: `Problem ${overrides.identity}`,
    rating: 1500,
    tags: ['dp'],
    solvedCount: 10,
    ...overrides,
  };
}

function accepted(identity: string): NormalizedSubmission {
  const [contestId, index] = identity.split(':');
  return {
    id: 1,
    creationTimeSeconds: 1,
    contestId: Number(contestId),
    problemIndex: index ?? 'A',
    problemIdentity: identity,
    rating: 1500,
    tags: ['dp'],
    verdict: 'accepted',
    language: null,
    participantType: null,
  };
}

function select(
  catalog: NormalizedProblem[],
  options: {
    weaknesses?: DeterministicAnalysis['weaknesses'];
    topicStatistics?: DeterministicAnalysis['topicStatistics'];
    submissions?: NormalizedSubmission[];
    profile?: NormalizedProfile;
  } = {},
): RecommendedProblem[] {
  return selectRecommendedProblems({
    profile: options.profile ?? profile,
    deterministic: deterministic({
      weaknesses: options.weaknesses ?? [],
      topicStatistics: options.topicStatistics ?? [],
    }),
    submissions: options.submissions ?? [],
    catalog,
  });
}

const weakDp = {
  tag: 'dp',
  classification: 'growth_area' as const,
  evidence: {
    attemptedProblems: 6,
    topicSolveRate: 1 / 3,
    overallSolveRate: 0.5,
    differenceFromOverall: -1 / 6,
  },
};
const dpTopic = {
  tag: 'dp',
  submissionCount: 6,
  acceptedSubmissionCount: 2,
  uniqueProblemsAttempted: 6,
  uniqueProblemsSolved: 2,
  solveRate: 1 / 3,
};

describe('selectRecommendedProblems', () => {
  it('excludes solved problems and cites weak tag evidence in the reason', () => {
    const result = select([
      problem({ identity: '1:A' }),
      problem({ identity: '1:B' }),
    ], {
      weaknesses: [weakDp],
      topicStatistics: [dpTopic],
      submissions: [accepted('1:A')],
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      contestId: 1,
      problemIndex: 'B',
      problemIdentity: '1:B',
      title: 'Problem 1:B',
      rating: 1500,
      tags: ['dp'],
      reason: 'Weak tag "dp" (33% solve rate over 6 problems); rating 1500 fits your current 1500.',
      url: 'https://codeforces.com/problemset/problem/1/B',
    });
  });

  it('ranks deterministically by overlap, distance, solvedCount, contestId and index', () => {
    const result = select([
      problem({ identity: '9:A', tags: ['dp'], rating: 1500, solvedCount: null }),
      problem({ identity: '3:A', tags: ['dp', 'graphs'], rating: 1500, solvedCount: 5 }),
      problem({ identity: '2:A', tags: ['dp'], rating: 1400, solvedCount: 1 }),
      problem({ identity: '1:B', tags: ['dp'], rating: 1500, solvedCount: 99 }),
      problem({ identity: '1:A', tags: ['dp'], rating: 1500, solvedCount: 99 }),
      problem({ identity: '4:A', tags: ['dp'], rating: 1500, solvedCount: 5 }),
    ], { weaknesses: [weakDp, { ...weakDp, tag: 'graphs' }] });

    expect(result.map((item) => item.problemIdentity)).toEqual([
      '3:A',
      '1:A',
      '1:B',
      '4:A',
      '9:A',
      '2:A',
    ]);
    expect(result[4]?.reason).toContain('rating 1500');
    expect(result[4]?.rating).toBe(1500);
  });

  it('widens the rating band once, then falls back to all ratings with weak tag overlap', () => {
    const widened = select([
      problem({ identity: '1:A', rating: 1900 }),
      problem({ identity: '1:B', rating: 1910 }),
      problem({ identity: '1:C', rating: 1920 }),
      problem({ identity: '1:D', rating: 1930 }),
      problem({ identity: '1:E', rating: 1940 }),
      problem({ identity: '2:A', rating: 2500 }),
    ], { weaknesses: [weakDp] });
    expect(widened.map((item) => item.problemIdentity)).toEqual([
      '1:A', '1:B', '1:C', '1:D', '1:E',
    ]);

    const fellBack = select([
      problem({ identity: '1:A', rating: 1900 }),
      problem({ identity: '1:B', rating: 3000 }),
    ], { weaknesses: [{ ...weakDp, tag: 'dp' }] });
    expect(fellBack.map((item) => item.problemIdentity)).toEqual(['1:A', '1:B']);

    const stillTagged = select([
      problem({ identity: '1:A', rating: 1900 }),
      problem({ identity: '2:A', rating: 1900, tags: ['math'] }),
    ], { weaknesses: [weakDp] });
    expect(stillTagged.map((item) => item.problemIdentity)).toEqual(['1:A']);
  });

  it('falls back to lowest topic solveRate tags when weaknesses are empty', () => {
    const result = select([
      problem({ identity: '1:A', tags: ['alpha'], rating: 1500 }),
      problem({ identity: '1:B', tags: ['beta'], rating: 1500 }),
      problem({ identity: '1:C', tags: ['unattempted'], rating: 1500 }),
    ], {
      topicStatistics: [
        { ...dpTopic, tag: 'beta', solveRate: 0.8 },
        { ...dpTopic, tag: 'alpha', solveRate: 0.2 },
        { ...dpTopic, tag: 'unattempted', solveRate: 0, uniqueProblemsAttempted: 0 },
      ],
    });

    expect(result.map((item) => item.problemIdentity)).toEqual(['1:A', '1:B']);
    expect(result[0]?.reason).toContain('Weak tag "alpha" (20% solve rate over 6 problems)');
  });

  it('uses rating-band candidates with no tag requirement when weak tags are empty', () => {
    const result = select([
      problem({ identity: '1:A', rating: 1500, tags: ['math'] }),
      problem({ identity: '2:A', rating: 3000, tags: ['math'] }),
    ]);
    expect(result.map((item) => item.problemIdentity)).toEqual(['1:A']);
    expect(result[0]?.reason).toBe('Unsolved problem rated 1500 near your current rating.');
  });

  it('returns at most six unique identities and handles empty candidates', () => {
    const many = Array.from({ length: 10 }, (_, index) => problem({
      identity: `${index + 1}:A`,
      tags: ['dp'],
    }));
    many.push(problem({ identity: '1:A', tags: ['dp'] }));

    const result = select(many, { weaknesses: [weakDp] });
    expect(result).toHaveLength(6);
    expect(new Set(result.map((item) => item.problemIdentity)).size).toBe(6);
    expect(select([], { weaknesses: [weakDp] })).toEqual([]);
  });

  it('defaults target rating to maxRating then 1200', () => {
    const maxOnly = { ...profile, rating: null, maxRating: 1800 };
    const maxResult = select(
      [problem({ identity: '1:A', rating: 1900, tags: ['dp'] })],
      { profile: maxOnly, weaknesses: [weakDp] },
    );
    expect(maxResult[0]?.reason).toContain('fits your current 1800');

    const none = { ...profile, rating: null, maxRating: null };
    const defaultResult = select(
      [problem({ identity: '1:A', rating: 1200, tags: ['dp'] })],
      { profile: none, weaknesses: [weakDp] },
    );
    expect(defaultResult[0]?.reason).toContain('fits your current 1200');
  });
});
