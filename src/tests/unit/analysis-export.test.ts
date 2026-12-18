import { formatReportCsv, formatReportMarkdown } from '../../modules/analysis/analysis-export';
import type { AnalysisReportV1 } from '../../modules/analysis/engine/schemas/analysis-report.schema';

const report = {
  schemaVersion: '1.0.0',
  metadata: {
    analysisId: 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
    generatedAt: '2026-01-03T10:16:00.000Z',
    analysisWindow: { startAt: null, endAt: null },
    source: { provider: 'codeforces', handle: 'tourist', submissionsFetched: 0, ratingChangesFetched: 0 },
    metricVersion: '1.0.0',
    ai: { provider: 'google-genai', model: 'gemini-test', promptVersion: '1.1.0' },
  },
  analysisWindow: { startAt: null, endAt: null },
  profile: {
    handle: 'tourist',
    rank: null,
    maxRank: null,
    rating: 1500,
    maxRating: 1600,
    contribution: null,
    friendOfCount: null,
    registrationTimeSeconds: null,
  },
  activityMetrics: {
    submissionCount: 10,
    acceptedSubmissionCount: 6,
    failedSubmissionCount: 4,
    unjudgedSubmissionCount: 0,
    nonAcceptedSubmissionCount: 4,
    uniqueProblemsAttempted: 5,
    uniqueProblemsSolved: 3,
    activeDays: 2,
    observedDays: 7,
    submissionAcceptanceRate: 0.6,
    uniqueProblemSolveRate: 0.6,
  },
  performanceMetrics: {
    averageAcceptedAttemptsPerSolvedProblem: null,
    medianAcceptedAttemptsPerSolvedProblem: null,
    averageSolveDurationSeconds: null,
    contestCount: 0,
  },
  topicStatistics: [{
    tag: 'dp',
    submissionCount: 5,
    acceptedSubmissionCount: 3,
    uniqueProblemsAttempted: 2,
    uniqueProblemsSolved: 1,
    solveRate: 0.5,
  }],
  difficultyStatistics: [],
  consistencyMetrics: {
    activeDays: 2,
    observedDays: 7,
    longestActiveStreakDays: 1,
    activeDayRatio: 0.28,
    averageSubmissionsPerActiveDay: 5,
    medianDaysBetweenActiveDays: 1,
  },
  languageStatistics: [],
  ratingProgression: [],
  strengths: [],
  weaknesses: [],
  interpretations: {
    performance: { summary: 'Performance summary.', observations: [] },
    topics: { summary: 'Topics summary.', insights: [] },
    difficulty: { summary: 'Difficulty summary.', insights: [] },
    consistency: { summary: 'Consistency summary.', observations: [] },
    recommendations: { items: [] },
  },
} as unknown as AnalysisReportV1;

describe('analysis exports', () => {
  it('renders markdown report with profile, topic table, and interpretations', () => {
    const markdown = formatReportMarkdown(report);
    expect(markdown).toContain('# Codeforces Analysis - tourist');
    expect(markdown).toContain('| dp | 2 | 1 | 50.0% |');
    expect(markdown).toContain('Performance summary.');
  });

  it('renders csv rows and escapes values', () => {
    const csv = formatReportCsv(report);
    expect(csv).toContain('section,label,metric,value');
    expect(csv).toContain('profile,tourist,rating,1500');
    expect(csv).toContain('topic,dp,solveRate,0.5');
  });

  it('prefixes formula-leading csv cells with a quote', () => {
    const injected = {
      ...report,
      profile: { ...report.profile, handle: '-tourist' },
      topicStatistics: [{ ...report.topicStatistics[0], tag: '=1+1' }],
    } as unknown as AnalysisReportV1;
    const csv = formatReportCsv(injected);
    expect(csv).toContain("profile,'-tourist,rating,1500");
    expect(csv).toContain("topic,'=1+1,attemptedProblems,2");
  });
});
