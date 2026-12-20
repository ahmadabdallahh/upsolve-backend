import {
  TRAINING_PLAN_MAX_ITEMS,
  TRAINING_PLAN_TARGET_ITEMS,
  selectTrainingProblems,
} from '../../modules/training/training.selector';
import type { SelectedTrainingProblem } from '../../modules/training/training.selector';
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

function failed(identity: string, participantType: string | null): NormalizedSubmission {
  const [contestId, index] = identity.split(':');
  return {
    id: 2,
    creationTimeSeconds: 2,
    contestId: Number(contestId),
    problemIndex: index ?? 'A',
    problemIdentity: identity,
    rating: 1500,
    tags: ['dp'],
    verdict: 'failed',
    language: null,
    participantType,
  };
}

function select(
  catalog: NormalizedProblem[],
  options: {
    weaknesses?: DeterministicAnalysis['weaknesses'];
    topicStatistics?: DeterministicAnalysis['topicStatistics'];
    difficultyStatistics?: DeterministicAnalysis['difficultyStatistics'];
    submissions?: NormalizedSubmission[];
    solvedProblemIdentities?: Iterable<string>;
    profile?: NormalizedProfile;
    ratingProgression?: DeterministicAnalysis['ratingProgression'];
    missedOpportunities?: import('../../modules/training/training.selector').MissedOpportunityPriorityInput[];
  } = {},
): SelectedTrainingProblem[] {
  return selectTrainingProblems({
    report: deterministic({
      profile: options.profile ?? profile,
      weaknesses: options.weaknesses ?? [],
      topicStatistics: options.topicStatistics ?? [],
      difficultyStatistics: options.difficultyStatistics ?? [],
      ratingProgression: options.ratingProgression ?? [],
    }),
    submissions: options.submissions ?? [],
    solvedProblemIdentities: options.solvedProblemIdentities,
    missedOpportunities: options.missedOpportunities,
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

describe('selectTrainingProblems', () => {
  it('prioritizes weak-tag overlap and cites the weak tag in the reason', () => {
    const result = select([
      problem({ identity: '1:A', tags: ['math'], rating: 1500 }),
      problem({ identity: '1:B', tags: ['dp'], rating: 1500 }),
    ], {
      weaknesses: [weakDp],
      topicStatistics: [dpTopic],
    });

    expect(result.map((item) => item.problemIdentity)).toEqual(['1:B', '1:A']);
    expect(result[0]).toEqual({
      contestId: 1,
      problemIndex: 'B',
      problemIdentity: '1:B',
      title: 'Problem 1:B',
      rating: 1500,
      tags: ['dp'],
      reason: 'Weak-tag practice: Weak tag "dp" (33% solve rate over 6 problems); rating 1500 fits your current rating (1500).',
      origin: 'weak_tag',
    });
  });

  it('excludes accepted submissions and solvedProblemIdentities', () => {
    const result = select([
      problem({ identity: '1:A' }),
      problem({ identity: '1:B' }),
      problem({ identity: '1:C' }),
      problem({ identity: '1:D' }),
    ], {
      weaknesses: [weakDp],
      submissions: [accepted('1:A')],
      solvedProblemIdentities: new Set(['1:C']),
    });

    expect(result.map((item) => item.problemIdentity)).toEqual(['1:B', '1:D']);
  });

  it('uses maxRating when current rating is missing', () => {
    const maxOnly = { ...profile, rating: null, maxRating: 1800 };
    const result = select([
      problem({ identity: '1:A', rating: 1300, tags: ['math'] }),
      problem({ identity: '1:B', rating: 1800, tags: ['math'] }),
    ], { profile: maxOnly });

    expect(result.map((item) => item.problemIdentity)).toEqual(['1:B', '1:A']);
    expect(result[0]?.reason).toBe('Weak-tag practice: Unsolved problem rated 1800 near your max rating (1800).');
  });

  it('uses lowest-solve-rate attempted difficulty bucket midpoint when profile has no rating', () => {
    const unrated = { ...profile, rating: null, maxRating: null };
    const result = select([
      problem({ identity: '1:A', rating: 1200, tags: ['math'] }),
      problem({ identity: '1:B', rating: 1100, tags: ['math'] }),
    ], {
      profile: unrated,
      difficultyStatistics: [
        {
          label: '1600-1799',
          minRating: 1600,
          maxRatingExclusive: 1800,
          isUnrated: false,
          attemptedProblems: 2,
          solvedProblems: 1,
          solveRate: 0.5,
        },
        {
          label: '1000-1199',
          minRating: 1000,
          maxRatingExclusive: 1200,
          isUnrated: false,
          attemptedProblems: 4,
          solvedProblems: 1,
          solveRate: 0.25,
        },
        {
          label: 'unrated',
          minRating: null,
          maxRatingExclusive: null,
          isUnrated: true,
          attemptedProblems: 3,
          solvedProblems: 0,
          solveRate: 0,
        },
      ],
    });

    expect(result.map((item) => item.problemIdentity)).toEqual(['1:B', '1:A']);
    expect(result[0]?.reason).toBe('Weak-tag practice: Unsolved problem rated 1100 near a starting rating (1100).');
  });

  it('defaults to 1200 when profile has no rating and no attempted difficulty bucket', () => {
    const unrated = { ...profile, rating: null, maxRating: null };
    const result = select([problem({ identity: '1:A', rating: 1200, tags: ['math'] })], {
      profile: unrated,
    });

    expect(result[0]?.reason).toBe('Weak-tag practice: Unsolved problem rated 1200 near a starting rating (1200).');
  });

  it('returns between target and max items when enough candidates exist', () => {
    expect(TRAINING_PLAN_TARGET_ITEMS).toBe(5);
    expect(TRAINING_PLAN_MAX_ITEMS).toBe(7);

    const many = Array.from({ length: 12 }, (_, index) => problem({
      identity: `${index + 1}:A`,
      tags: ['dp'],
    }));

    const result = select(many, { weaknesses: [weakDp] });
    expect(result).toHaveLength(TRAINING_PLAN_MAX_ITEMS);
    expect(new Set(result.map((item) => item.problemIdentity)).size).toBe(TRAINING_PLAN_MAX_ITEMS);

    const five = select(many.slice(0, 5), { weaknesses: [weakDp] });
    expect(five).toHaveLength(TRAINING_PLAN_TARGET_ITEMS);
  });

  it('ranks deterministically by overlap, distance, solvedCount, contestId and index', () => {
    const catalog = [
      problem({ identity: '9:A', tags: ['dp'], rating: 1500, solvedCount: null }),
      problem({ identity: '3:A', tags: ['dp', 'graphs'], rating: 1500, solvedCount: 5 }),
      problem({ identity: '2:A', tags: ['dp'], rating: 1400, solvedCount: 1 }),
      problem({ identity: '1:B', tags: ['dp'], rating: 1500, solvedCount: 99 }),
      problem({ identity: '1:A', tags: ['dp'], rating: 1500, solvedCount: 99 }),
      problem({ identity: '4:A', tags: ['dp'], rating: 1500, solvedCount: 5 }),
      problem({ identity: '1:A', tags: ['dp'], rating: 1500, solvedCount: 99 }),
    ];
    const weaknesses = [weakDp, { ...weakDp, tag: 'graphs' }];

    const expected = [
      '3:A',
      '1:A',
      '1:B',
      '4:A',
      '9:A',
      '2:A',
    ];
    expect(select(catalog, { weaknesses }).map((item) => item.problemIdentity)).toEqual(expected);
    expect(select([...catalog].reverse(), { weaknesses }).map((item) => item.problemIdentity))
      .toEqual(expected);
  });

  it('returns an empty array when catalog or candidates are empty', () => {
    expect(select([], { weaknesses: [weakDp] })).toEqual([]);
    expect(select([
      problem({ identity: '1:A' }),
      problem({ identity: '1:B', rating: null }),
    ], { weaknesses: [weakDp], submissions: [accepted('1:A')] })).toEqual([]);
  });

  it('produces a deterministic reason capped at 300 characters', () => {
    const weaknesses = Array.from({ length: 14 }, (_, index) => ({
      ...weakDp,
      tag: `weak-tag-${String(index).padStart(2, '0')}`,
    }));
    const catalog = [problem({
      identity: '1:A',
      tags: weaknesses.map((weakness) => weakness.tag),
      rating: 1500,
    })];

    const first = select(catalog, { weaknesses });
    const second = select(catalog, { weaknesses });
    const reason = first[0]?.reason ?? '';
    expect(reason).toBe(second[0]?.reason);
    expect(reason.length).toBeLessThanOrEqual(300);
    expect(reason.startsWith('Weak-tag practice:')).toBe(true);
    expect(reason).toContain('rating 1500 fits');
  });

  it('uses neutral reason wording for out-of-band fallback problems', () => {
    const result = select([problem({ identity: '1:A', rating: 2600 })], {
      weaknesses: [weakDp],
    });

    expect(result[0]?.reason).toBe(
      'Weak-tag practice: Unsolved problem rated 2600 added to fill your weekly plan (target 1500).',
    );
  });
  it('seeds missed contest and attempted-unsolved problems before weak-tag fillers with origins', () => {
    const catalog = [
      problem({ identity: '1:A', tags: ['math'], rating: 1500 }),
      problem({ identity: '1:B', tags: ['math'], rating: 1500 }),
      problem({ identity: '2:A', tags: ['dp'], rating: 1500 }),
      problem({ identity: '2:B', tags: ['dp'], rating: 1500 }),
      problem({ identity: '2:C', tags: ['dp'], rating: 1500 }),
    ];
    const result = select(catalog, {
      weaknesses: [weakDp],
      submissions: [
        failed('1:A', 'CONTESTANT'),
        failed('1:B', 'PRACTICE'),
        accepted('99:A'),
      ],
    });

    expect(result[0]).toMatchObject({
      problemIdentity: '1:A',
      origin: 'missed_contest',
    });
    expect(result[0]?.reason.startsWith('Missed contest problem:')).toBe(true);
    expect(result[1]).toMatchObject({
      problemIdentity: '1:B',
      origin: 'attempted_unsolved',
    });
    expect(result[1]?.reason.startsWith('Attempted but unsolved:')).toBe(true);
    expect(result.slice(2).every((item) => item.origin === 'weak_tag')).toBe(true);
  });

  it('ignores single-attempt difficulty buckets and caps fallback target by solved history', () => {
    const unrated = { ...profile, rating: null, maxRating: null };
    const result = select([
      problem({ identity: '1:A', rating: 1100, tags: ['math'] }),
      problem({ identity: '1:B', rating: 900, tags: ['math'] }),
    ], {
      profile: unrated,
      submissions: [{
        ...accepted('99:A'),
        rating: 900,
      }],
      difficultyStatistics: [
        {
          label: '1600-1799',
          minRating: 1600,
          maxRatingExclusive: 1800,
          isUnrated: false,
          attemptedProblems: 1,
          solvedProblems: 0,
          solveRate: 0,
        },
        {
          label: '1000-1199',
          minRating: 1000,
          maxRatingExclusive: 1200,
          isUnrated: false,
          attemptedProblems: 3,
          solvedProblems: 1,
          solveRate: 0.33,
        },
      ],
    });

    expect(result[0]?.reason).toBe(
      'Weak-tag practice: Unsolved problem rated 900 near a starting rating (900).',
    );
  });

  it('uses weighted higher-attempt buckets and falls back to default target without eligible buckets', () => {
    const unrated = { ...profile, rating: null, maxRating: null };
    const result = select([problem({ identity: '1:A', rating: 1500, tags: ['math'] })], {
      profile: unrated,
      difficultyStatistics: [{
        label: '1400-1599',
        minRating: 1400,
        maxRatingExclusive: 1600,
        isUnrated: false,
        attemptedProblems: 2,
        solvedProblems: 0,
        solveRate: 0,
      }],
    });
    expect(result[0]?.reason).toBe(
      'Weak-tag practice: Unsolved problem rated 1500 near a starting rating (1200).',
    );
  });
  it('prioritizes high-priority missed-opportunity problems, includes unrated ones, and labels weak-tag fillers', () => {
    const catalog = [
      problem({ identity: '10:A', tags: ['math'], rating: null }),
      problem({ identity: '10:B', tags: ['math'], rating: 1500 }),
      problem({ identity: '20:A', tags: ['dp'], rating: 1500 }),
    ];
    const report = deterministic({
      profile: { ...profile, rating: 1500 },
      weaknesses: [weakDp],
      topicStatistics: [dpTopic],
      ratingProgression: [{
        contestId: 10,
        contestName: 'Round 10',
        date: '2026-01-01T00:00:00.000Z',
        ratingBefore: 1500,
        ratingAfter: 1520,
        change: 20,
      }],
    });
    const failedSubmission = (identity: string, participantType: string | null, rating: number | null) => ({
      ...failed(identity, participantType),
      rating,
    });
    const result = selectTrainingProblems({
      report,
      catalog,
      submissions: [
        failedSubmission('10:A', 'CONTESTANT', 1200),
        failedSubmission('10:B', 'CONTESTANT', 1800),
      ],
    });

    expect(result[0]).toMatchObject({
      problemIdentity: '10:A',
      rating: null,
      origin: 'missed_contest',
    });
    expect(result[0]?.reason.startsWith('Missed contest problem (high priority):')).toBe(true);
    expect(result[1]).toMatchObject({ problemIdentity: '10:B', origin: 'missed_contest' });
    expect(result[1]?.reason.startsWith('Missed contest problem:')).toBe(true);
    expect(result[2]).toMatchObject({ problemIdentity: '20:A', origin: 'weak_tag' });
    expect(result[2]?.reason.startsWith('Weak-tag practice:')).toBe(true);
  });

  it('uses explicit missed-opportunity priorities when provided', () => {
    const result = select([problem({ identity: '1:A', tags: ['math'] })], {
      submissions: [failed('1:A', 'PRACTICE')],
      missedOpportunities: [{ problemIdentity: '1:A', priority: 'high' }],
    });

    expect(result[0]).toMatchObject({ origin: 'missed_contest' });
    expect(result[0]?.reason.startsWith('Missed contest problem (high priority):')).toBe(true);
  });

});
