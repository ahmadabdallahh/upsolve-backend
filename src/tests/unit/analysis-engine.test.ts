import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import { deterministicAnalysisSchema } from '../../modules/analysis/engine/schemas/deterministic-analysis.schema';
import type { NormalizedRatingChange, NormalizedSubmission, NormalizedProfile } from '../../modules/codeforces/normalizer';
import { calculateSignals } from '../../modules/analysis/engine/evidence-signals';
import type { TopicStatistic } from '../../modules/analysis/engine/analysis.types';

const profile: NormalizedProfile = {
  handle: 'tourist',
  rank: 'legendary grandmaster',
  maxRank: 'legendary grandmaster',
  rating: 3200,
  maxRating: 4000,
  contribution: 10,
  friendOfCount: 0,
  registrationTimeSeconds: 1_600_000_000,
};

const submissions: NormalizedSubmission[] = [
  submission(1, '10:A', 1_704_067_200, 'failed', 800, ['math'], 'GNU C++20'),
  submission(2, '10:A', 1_704_070_800, 'accepted', 800, ['math'], 'GNU C++20'),
  submission(3, '10:B', 1_704_153_600, 'accepted', 1000, ['dp'], 'GNU C++20'),
  submission(4, '10:C', 1_704_326_400, 'unjudged', null, ['math'], null),
];

function submission(
  id: number,
  problemIdentity: string,
  creationTimeSeconds: number,
  verdict: NormalizedSubmission['verdict'],
  rating: number | null,
  tags: string[],
  language: string | null,
): NormalizedSubmission {
  const [contest, problemIndex] = problemIdentity.split(':');
  return {
    id,
    creationTimeSeconds,
    contestId: Number(contest),
    problemIndex: problemIndex ?? null,
    problemIdentity,
    rating,
    tags,
    verdict,
    language,
    participantType: null,
  };
}

const ratingChanges: NormalizedRatingChange[] = [{
  contestId: 10,
  contestName: 'Round 10',
  date: '2024-01-03T00:00:00.000Z',
  ratingUpdateTimeSeconds: 1_704_240_000,
  ratingBefore: 1500,
  ratingAfter: 1600,
  change: 100,
  rank: null,
}];

describe('DeterministicAnalysisEngine', () => {
  it('distinguishes submission-level metrics from unique-problem metrics', () => {
    const report = new DeterministicAnalysisEngine().analyze({ profile, submissions, ratingChanges });

    expect(deterministicAnalysisSchema.parse(report)).toEqual(report);
    expect(report.activityMetrics).toMatchObject({
      submissionCount: 4,
      acceptedSubmissionCount: 2,
      failedSubmissionCount: 1,
      unjudgedSubmissionCount: 1,
      nonAcceptedSubmissionCount: 2,
      uniqueProblemsAttempted: 3,
      uniqueProblemsSolved: 2,
      submissionAcceptanceRate: 0.5,
      uniqueProblemSolveRate: 2 / 3,
    });
    expect(report.performanceMetrics).toMatchObject({
      averageAcceptedAttemptsPerSolvedProblem: 1.5,
      medianAcceptedAttemptsPerSolvedProblem: 1.5,
      averageSolveDurationSeconds: 1800,
      contestCount: 1,
    });
    expect(report.topicStatistics).toMatchObject([
      { tag: 'dp', submissionCount: 1, uniqueProblemsAttempted: 1, uniqueProblemsSolved: 1 },
      { tag: 'math', submissionCount: 3, uniqueProblemsAttempted: 2, uniqueProblemsSolved: 1 },
    ]);
    expect(report.topicStrengthMap).toEqual([
      {
        tag: 'dp',
        state: 'weak',
        solveRate: 1,
        attemptedProblems: 1,
        solvedProblems: 1,
        recentAcceptanceRate: 1,
        earlierAcceptanceRate: null,
        recentSubmissionCount: 1,
        trendDelta: null,
      },
      {
        tag: 'math',
        state: 'weak',
        solveRate: 0.5,
        attemptedProblems: 2,
        solvedProblems: 1,
        recentAcceptanceRate: 0.5,
        earlierAcceptanceRate: 0,
        recentSubmissionCount: 2,
        trendDelta: 0.5,
      },
    ]);
  });

  it('chunks analysis work with cooperative yields and matches sync output', async () => {
    const engine = new DeterministicAnalysisEngine();
    const yieldFn = jest.fn().mockResolvedValue(undefined);
    const asyncReport = await engine.analyzeAsync(
      { profile, submissions, ratingChanges },
      { chunkSize: 1, yieldFn },
    );
    expect(yieldFn).toHaveBeenCalled();
    expect(asyncReport).toEqual(engine.analyze({ profile, submissions, ratingChanges }));
  });


  it('deduplicates identical submission IDs and rejects conflicting duplicates', () => {
    const engine = new DeterministicAnalysisEngine();
    const duplicate = submissions[0]!;
    const result = engine.analyze({ profile, submissions: [...submissions, duplicate], ratingChanges });

    expect(result.activityMetrics.submissionCount).toBe(4);
    expect(() => engine.analyze({
      profile,
      submissions: [...submissions, { ...duplicate, verdict: 'accepted' }],
      ratingChanges,
    })).toThrow();
  });

  it('returns null rates and zero counts for an empty history', () => {
    const report = new DeterministicAnalysisEngine().analyze({
      profile,
      submissions: [],
      ratingChanges: [],
    });

    expect(report.activityMetrics).toMatchObject({
      submissionCount: 0,
      uniqueProblemsAttempted: 0,
      uniqueProblemsSolved: 0,
      submissionAcceptanceRate: null,
      uniqueProblemSolveRate: null,
      activeDays: 0,
      observedDays: 0,
    });
    expect(report.performanceMetrics.averageAcceptedAttemptsPerSolvedProblem).toBeNull();
    expect(report.analysisWindow).toEqual({ startAt: null, endAt: null });
  });

  it('calculates UTC consistency and excludes insufficient topic samples from signals', () => {
    const report = new DeterministicAnalysisEngine().analyze({ profile, submissions, ratingChanges });

    expect(report.consistencyMetrics).toMatchObject({
      activeDays: 3,
      observedDays: 4,
      longestActiveStreakDays: 2,
      activeDayRatio: 0.75,
      averageSubmissionsPerActiveDay: 4 / 3,
      medianDaysBetweenActiveDays: 1.5,
    });
    expect(report.strengths).toEqual([]);
    expect(report.weaknesses).toEqual([]);
    expect(report.difficultyStatistics.map(({ label }) => label)).toEqual([
      '800-999',
      '1000-1199',
      'unrated',
    ]);
  });

  it('emits relative signals only after five unique topic attempts and a 0.15 gap', () => {
    const observations = Array.from({ length: 10 }, (_, index) => submission(
      index + 10,
      `20:${index}`,
      1_704_067_200 + index,
      index < 5 ? 'failed' : 'accepted',
      800,
      [index < 5 ? 'dp' : 'math'],
      'GNU C++20',
    ));
    const report = new DeterministicAnalysisEngine().analyze({
      profile,
      submissions: observations,
      ratingChanges: [],
    });

    expect(report.strengths.map(({ tag }) => tag)).toEqual(['math']);
    expect(report.weaknesses.map(({ tag }) => tag)).toEqual(['dp']);
  });

  it('sorts topics and languages by code point rather than locale order', () => {
    const report = new DeterministicAnalysisEngine().analyze({
      profile,
      submissions: [
        submission(20, '30:A', 1_704_067_200, 'accepted', 800, ['alpha'], 'rust'),
        submission(21, '30:B', 1_704_067_201, 'accepted', 800, ['Zeta'], 'Zig'),
        submission(22, '30:C', 1_704_067_202, 'accepted', 800, ['beta'], 'Python'),
      ],
      ratingChanges: [],
    });

    expect(report.topicStatistics.map(({ tag }) => tag)).toEqual(['Zeta', 'alpha', 'beta']);
    expect(report.languageStatistics.map(({ language }) => language)).toEqual(['Python', 'Zig', 'rust']);
  });

  it('keeps strengths reachable at high overall solve rates and requires larger weakness samples', () => {
    const topic = (tag: string, attempted: number, solved: number): TopicStatistic => ({
      tag,
      submissionCount: attempted,
      acceptedSubmissionCount: solved,
      uniqueProblemsAttempted: attempted,
      uniqueProblemsSolved: solved,
      solveRate: attempted ? solved / attempted : null,
    });
    const signals = calculateSignals([
      topic('mastered', 30, 30),
      topic('small_gap', 7, 4),
      topic('real_gap', 100, 40),
    ], 0.95, 1_000);

    expect(signals.strengths.map(({ tag }) => tag)).toEqual(['mastered']);
    expect(signals.weaknesses.map(({ tag }) => tag)).toEqual(['real_gap']);
    expect(signals.weaknesses.some(({ tag }) => tag === 'small_gap')).toBe(false);
  });

  it('keeps strengths and the topic strength map coherent for high overall solve rates', () => {
    const highRateSubmissions: NormalizedSubmission[] = [];
    for (let index = 0; index < 10; index += 1) {
      highRateSubmissions.push(submission(
        100 + index,
        `40:${String.fromCharCode(65 + index)}`,
        1_704_067_200 + index,
        'accepted',
        1200,
        ['mastered'],
        'GNU C++20',
      ));
    }
    for (let index = 0; index < 10; index += 1) {
      highRateSubmissions.push(submission(
        200 + index,
        `41:${String.fromCharCode(65 + index)}`,
        1_704_067_200 + index,
        index < 9 ? 'accepted' : 'failed',
        1200,
        ['solid'],
        'GNU C++20',
      ));
    }
    const report = new DeterministicAnalysisEngine().analyze({
      profile,
      submissions: highRateSubmissions,
      ratingChanges: [],
    });

    expect(report.activityMetrics.uniqueProblemSolveRate).toBe(0.95);
    expect(report.strengths.length).toBeGreaterThan(0);
    expect(report.topicStrengthMap?.filter(({ state }) => state === 'strong').map(({ tag }) => tag))
      .toEqual(expect.arrayContaining(report.strengths.map(({ tag }) => tag)));
  });

  it('rejects deterministic reports whose aggregate invariants do not hold', () => {
    const report = new DeterministicAnalysisEngine().analyze({ profile, submissions, ratingChanges });
    const invalid = structuredClone(report);
    invalid.activityMetrics.submissionCount += 1;

    expect(() => deterministicAnalysisSchema.parse(invalid)).toThrow();

    const invalidStrength = structuredClone(report);
    invalidStrength.topicStrengthMap![0]!.tag = 'unknown';
    expect(() => deterministicAnalysisSchema.parse(invalidStrength)).toThrow();
  });
});
