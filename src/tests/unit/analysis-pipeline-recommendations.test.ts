import { AnalysisPipeline } from '../../modules/analysis/analysis.pipeline';
import { AnalysisSectionRunner } from '../../modules/analysis/analysis.section-runner';
import type { AnalysisRecord } from '../../modules/analysis/analysis.types';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import type { AnalysisInterpreter, AnalysisSections } from '../../modules/ai/ai.types';
import type { DeterministicAnalysis } from '../../modules/analysis/engine/analysis.types';
import type { CodeforcesClient } from '../../modules/codeforces/codeforces.client';
import type { NormalizedProfile } from '../../modules/codeforces/normalizer';
import type { ProblemRecommender } from '../../modules/recommendations/problem-recommender';
import type { RecommendedProblem } from '../../modules/recommendations/recommendation.selector';

const record: AnalysisRecord = {
  id: 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
  userId: 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac',
  codeforcesUsername: 'tourist',
  selection: null,
  status: 'processing',
  fullContent: null,
  errorCode: null,
  startedAt: '2026-01-03T10:15:00.000Z',
  completedAt: null,
  createdAt: '2026-01-03T10:15:00.000Z',
};

const profile: NormalizedProfile = {
  handle: 'tourist',
  rank: null,
  maxRank: null,
  rating: 1500,
  maxRating: null,
  contribution: null,
  friendOfCount: null,
  registrationTimeSeconds: null,
};

function validSections(deterministic: DeterministicAnalysis): AnalysisSections {
  const bucket = deterministic.difficultyStatistics[0];
  return {
    performance: {
      summary: 'Performance was summarized.',
      observations: [{
        metricPath: 'activityMetrics.submissionCount',
        observation: 'Submissions were counted.',
      }],
    },
    topics: { summary: 'Topics were summarized.', insights: [] },
    difficulty: {
      summary: 'Difficulty was summarized.',
      insights: bucket ? [{
        bucket: bucket.label,
        classification: 'mixed',
        explanation: 'Observed difficulty was summarized.',
      }] : [],
    },
    consistency: {
      summary: 'Consistency was summarized.',
      observations: [{
        metricPath: 'consistencyMetrics.observedDays',
        observation: 'Observed days were counted.',
      }],
    },
    recommendations: { items: [] },
  };
}

const recommended: RecommendedProblem = {
  contestId: 1900,
  problemIndex: 'C',
  problemIdentity: '1900:C',
  title: 'Graph Problem',
  rating: 1500,
  tags: ['graphs'],
  reason: 'Weak tag "graphs" (20% solve rate over 5 problems); rating 1500 fits your current 1500.',
  url: 'https://codeforces.com/problemset/problem/1900/C',
};

const codeforces: CodeforcesClient = {
  getUserInfo: async () => profile,
  getUserRating: async () => [],
  getUserStatus: async () => [{
    id: 1,
    creationTimeSeconds: 1_700_000_000,
    contestId: 1900,
    problemIndex: 'A',
    problemIdentity: '1900:A',
    rating: 800,
    tags: ['math'],
    verdict: 'accepted',
    language: 'GNU C++20',
    participantType: 'CONTESTANT',
  }],
};

const profileInput = { profile, ratingChanges: [], submissions: [{
  id: 1,
  creationTimeSeconds: 1_700_000_000,
  contestId: 1900,
  problemIndex: 'A',
  problemIdentity: '1900:A',
  rating: 800,
  tags: ['math'],
  verdict: 'accepted' as const,
  language: 'GNU C++20',
  participantType: 'CONTESTANT',
}] };
const sections = validSections(new DeterministicAnalysisEngine().analyze(profileInput));

const interpreter: AnalysisInterpreter = {
  async generateSection(section) {
    return {
      content: sections[section],
      provider: 'google-genai',
      model: 'gemini-test',
      promptVersion: '1.1.0',
    };
  },
};

const events = { progress: jest.fn(), section: jest.fn() };

function createPipeline(recommender?: ProblemRecommender): AnalysisPipeline {
  return new AnalysisPipeline(
    codeforces,
    new DeterministicAnalysisEngine(),
    new AnalysisSectionRunner(interpreter),
    () => new Date('2026-01-03T10:16:00.000Z'),
    recommender,
  );
}

describe('AnalysisPipeline recommendations', () => {
  it('includes recommender results in the completed report', async () => {
    const recommend = jest.fn().mockResolvedValue([recommended]);
    const report = await createPipeline({ recommend }).run(
      record,
      new AbortController().signal,
      events,
      () => undefined,
    );

    expect(recommend).toHaveBeenCalledWith(
      expect.objectContaining({
        profile,
        submissions: expect.arrayContaining([expect.objectContaining({ problemIdentity: '1900:A' })]),
        deterministic: expect.objectContaining({ profile }),
      }),
      expect.any(AbortSignal),
    );
    expect(report.recommendedProblems).toEqual([recommended]);
  });

  it('completes with an empty list and logs when recommendations fail', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const recommend = jest.fn().mockRejectedValue(new Error('problemset down'));

    const report = await createPipeline({ recommend }).run(
      record,
      new AbortController().signal,
      events,
      () => undefined,
    );

    expect(report.recommendedProblems).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('analysis.recommendations_unavailable'));
    warn.mockRestore();
  });

  it('rethrows the abort reason when the outer signal aborts', async () => {
    const controller = new AbortController();
    const reason = new Error('analysis cancelled');
    const recommend = jest.fn().mockImplementation(async () => {
      controller.abort(reason);
      throw new Error('aborted internally');
    });

    await expect(createPipeline({ recommend }).run(
      record,
      controller.signal,
      events,
      () => undefined,
    )).rejects.toBe(reason);
  });
});
