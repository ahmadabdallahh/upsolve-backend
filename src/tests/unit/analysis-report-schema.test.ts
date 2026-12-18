import { randomUUID } from 'node:crypto';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import { analysisReportV1Schema } from '../../modules/analysis/engine/schemas/analysis-report.schema';

const deterministic = new DeterministicAnalysisEngine().analyze({
  profile: {
    handle: 'tourist',
    rank: null,
    maxRank: null,
    rating: null,
    maxRating: null,
    contribution: null,
    friendOfCount: null,
    registrationTimeSeconds: null,
  },
  submissions: [],
  ratingChanges: [],
});

const report = {
  schemaVersion: '1.0.0',
  ...deterministic,
  metadata: {
    analysisId: randomUUID(),
    generatedAt: '2026-01-03T10:15:00.000Z',
    analysisWindow: { startAt: null, endAt: null },
    source: {
      provider: 'codeforces',
      handle: 'tourist',
      submissionsFetched: 0,
      ratingChangesFetched: 0,
    },
    metricVersion: '1.0.0',
    ai: { provider: 'google-genai', model: 'gemini-test', promptVersion: '1.1.0' },
  },
  interpretations: {
    performance: { summary: 'There is not enough activity to assess performance.', observations: [] },
    topics: { summary: 'There is not enough activity to assess topics.', insights: [] },
    difficulty: { summary: 'There is not enough activity to assess difficulty.', insights: [] },
    consistency: { summary: 'There is not enough activity to assess consistency.', observations: [] },
    recommendations: { items: [] },
  },
};

describe('analysis report schema', () => {
  it('accepts a complete report with null windows and empty history', () => {
    expect(analysisReportV1Schema.parse(report)).toMatchObject({
      schemaVersion: '1.0.0',
      metadata: { source: { handle: 'tourist' } },
      activityMetrics: { submissionCount: 0, submissionAcceptanceRate: null },
    });
  });

  it('accepts optional normalized selection metadata and keeps version 1.0.0', () => {
    const scoped = {
      ...report,
      metadata: {
        ...report.metadata,
        selection: { contestIds: [20, 10] },
      },
    };
    expect(analysisReportV1Schema.parse(scoped)).toMatchObject({
      schemaVersion: '1.0.0',
      metadata: {
        metricVersion: '1.0.0',
        selection: { contestIds: [10, 20] },
      },
    });
    expect((analysisReportV1Schema.parse(report)).metadata).not.toHaveProperty('selection');
    expect(analysisReportV1Schema.safeParse({
      ...report,
      metadata: {
        ...report.metadata,
        selection: { contestIds: [1], extra: true },
      },
    }).success).toBe(false);
  });

  it('accepts legacy reports without topicStrengthMap or recommendedProblems', () => {
    const { topicStrengthMap: _topicStrengthMap, ...legacy } = report;
    const parsed = analysisReportV1Schema.parse(legacy);

    expect(parsed).not.toHaveProperty('topicStrengthMap');
    expect(parsed).not.toHaveProperty('recommendedProblems');
  });

  it('accepts optional recommendedProblems within schema bounds', () => {
    const problem = {
      contestId: 20,
      problemIndex: 'C',
      problemIdentity: '20:C',
      title: 'Interesting Problem',
      rating: 1600,
      tags: ['dp', 'graphs'],
      reason: 'Targets your weakest topic with an appropriate rating.',
      url: 'https://codeforces.com/problemset/problem/20/C',
    };
    const withRecommendations = { ...report, recommendedProblems: [problem] };
    expect(analysisReportV1Schema.parse(withRecommendations)).toMatchObject({
      recommendedProblems: [{ problemIdentity: '20:C', rating: 1600 }],
    });
    expect(analysisReportV1Schema.safeParse({
      ...withRecommendations,
      recommendedProblems: [{ ...problem, url: 'not-a-url' }],
    }).success).toBe(false);
  });

  it('enforces recommendation count, reason length, and tag bounds', () => {
    const problem = {
      contestId: 20,
      problemIndex: 'C',
      problemIdentity: '20:C',
      title: 'Interesting Problem',
      rating: 1600,
      tags: Array.from({ length: 20 }, (_, index) => `tag${index}`),
      reason: 'x'.repeat(300),
      url: 'https://codeforces.com/problemset/problem/20/C',
    };
    const six = Array.from({ length: 6 }, (_, index) => ({
      ...problem,
      problemIndex: String(index),
      problemIdentity: `20:${index}`,
    }));
    expect(analysisReportV1Schema.safeParse({ ...report, recommendedProblems: six }).success).toBe(true);
    expect(analysisReportV1Schema.safeParse({
      ...report,
      recommendedProblems: [...six, { ...problem, problemIndex: '6', problemIdentity: '20:6' }],
    }).success).toBe(false);
    expect(analysisReportV1Schema.safeParse({
      ...report,
      recommendedProblems: [{ ...problem, reason: 'x'.repeat(301) }],
    }).success).toBe(false);
    expect(analysisReportV1Schema.safeParse({
      ...report,
      recommendedProblems: [{ ...problem, tags: [...problem.tags, 'extra'] }],
    }).success).toBe(false);
  });

  it('requires recentSubmissionCount in topic strength entries when the map exists', () => {
    const reportWithMap = {
      ...report,
      topicStatistics: [{
        tag: 'dp',
        submissionCount: 0,
        acceptedSubmissionCount: 0,
        uniqueProblemsAttempted: 0,
        uniqueProblemsSolved: 0,
        solveRate: null,
      }],
      topicStrengthMap: [{
        tag: 'dp',
        state: 'weak',
        solveRate: null,
        attemptedProblems: 0,
        solvedProblems: 0,
        recentAcceptanceRate: null,
        earlierAcceptanceRate: null,
        trendDelta: null,
      }],
    };
    expect(analysisReportV1Schema.safeParse(reportWithMap).success).toBe(false);
  });

  it('rejects mismatched profile metadata and unsupported AI references', () => {
    const invalidHandle = {
      ...report,
      metadata: {
        ...report.metadata,
        source: { ...report.metadata.source, handle: 'different' },
      },
    };
    expect(analysisReportV1Schema.safeParse(invalidHandle).success).toBe(false);

    const invalidReference = {
      ...report,
      interpretations: {
        ...report.interpretations,
        performance: {
          summary: 'A fabricated metric cannot pass final report validation.',
          observations: [{ metricPath: 'invented.metric', observation: 'Unsupported source.' }],
        },
      },
    };
    expect(analysisReportV1Schema.safeParse(invalidReference).success).toBe(false);
  });
});
