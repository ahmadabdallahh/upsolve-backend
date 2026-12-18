import { CodeforcesProblemRecommender } from '../../modules/recommendations/problem-recommender';
import { ProblemsetCache } from '../../modules/recommendations/problemset-cache';
import type { DeterministicAnalysis } from '../../modules/analysis/engine/analysis.types';
import type {
  NormalizedProblem,
  NormalizedProfile,
} from '../../modules/codeforces/normalizer';

const profile: NormalizedProfile = {
  handle: 'tourist',
  rank: null,
  maxRank: null,
  rating: 1200,
  maxRating: null,
  contribution: null,
  friendOfCount: null,
  registrationTimeSeconds: null,
};

const deterministic: DeterministicAnalysis = {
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
};

const catalog: NormalizedProblem[] = [{
  contestId: 1,
  index: 'A',
  identity: '1:A',
  title: 'Warmup',
  rating: 1200,
  tags: ['math'],
  solvedCount: 10,
}];

describe('CodeforcesProblemRecommender', () => {
  it('loads the catalog through the cache once and selects problems', async () => {
    const cache = new ProblemsetCache();
    const loader = jest.fn().mockResolvedValue(catalog);
    const recommender = new CodeforcesProblemRecommender(cache, loader);
    const input = { profile, deterministic, submissions: [] };
    const signal = new AbortController().signal;

    const first = await recommender.recommend(input, signal);
    const second = await recommender.recommend(input, signal);

    expect(first).toEqual([{
      contestId: 1,
      problemIndex: 'A',
      problemIdentity: '1:A',
      title: 'Warmup',
      rating: 1200,
      tags: ['math'],
      reason: 'Unsolved problem rated 1200 near your current rating (1200).',
      url: 'https://codeforces.com/problemset/problem/1/A',
    }]);
    expect(second).toEqual(first);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('excludes scoped identities solved outside the selected submissions', async () => {
    const cache = new ProblemsetCache();
    const loader = jest.fn().mockResolvedValue([
      ...catalog,
      {
        contestId: 2,
        index: 'B',
        identity: '2:B',
        title: 'Second',
        rating: 1200,
        tags: ['math'],
        solvedCount: 5,
      },
    ]);
    const recommender = new CodeforcesProblemRecommender(cache, loader);
    const signal = new AbortController().signal;

    const result = await recommender.recommend({
      profile,
      deterministic,
      submissions: [],
      solvedProblemIdentities: new Set(['1:A']),
    }, signal);

    expect(result.map((item) => item.problemIdentity)).toEqual(['2:B']);
  });
});
