import { AnalysisHistoryService } from '../../modules/analysis/analysis-history.service';
import type { AnalysisRecord, AnalysisRepository } from '../../modules/analysis/analysis.types';
import { compareReports } from '../../modules/analysis/analysis.compare';
import { compareAnalysesQuerySchema } from '../../modules/analysis/analysis.validation';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import { analysisReportV1Schema } from '../../modules/analysis/engine/schemas/analysis-report.schema';
import type { AnalysisReportV1 } from '../../modules/analysis/engine/schemas/analysis-report.schema';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const baseId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const targetId = 'b1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

const profile = {
  handle: 'tourist',
  rank: null,
  maxRank: null,
  rating: null,
  maxRating: null,
  contribution: null,
  friendOfCount: null,
  registrationTimeSeconds: null,
};

const interpretations = {
  performance: { summary: 'Insufficient data.', observations: [] },
  topics: { summary: 'Insufficient data.', insights: [] },
  difficulty: { summary: 'Insufficient data.', insights: [] },
  consistency: { summary: 'Insufficient data.', observations: [] },
  recommendations: { items: [] },
};

function makeReport(analysisId: string): AnalysisReportV1 {
  const deterministic = new DeterministicAnalysisEngine().analyze({
    profile,
    submissions: [],
    ratingChanges: [],
  });
  return analysisReportV1Schema.parse({
    schemaVersion: '1.0.0',
    ...deterministic,
    metadata: {
      analysisId,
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
    interpretations,
  });
}

function makeRecord(
  id: string,
  overrides: Partial<AnalysisRecord> = {},
): AnalysisRecord {
  return {
    id,
    userId,
    codeforcesUsername: 'tourist',
    selection: null,
    status: 'completed',
    fullContent: makeReport(id),
    errorCode: null,
    startedAt: '2026-01-03T10:15:00.000Z',
    completedAt: '2026-01-03T10:16:00.000Z',
    createdAt: '2026-01-03T10:15:00.000Z',
    ...overrides,
  };
}

function repository(overrides: Partial<AnalysisRepository> = {}): AnalysisRepository {
  return {
    createAndStart: jest.fn(),
    markCancelled: jest.fn(),
    markFailed: jest.fn(),
    complete: jest.fn(),
    listOwned: jest.fn().mockResolvedValue({ entries: [], hasMore: false }),
    findOwned: jest.fn(),
    deleteOwned: jest.fn(),
    bulkDeleteOwned: jest.fn(),
    createRetry: jest.fn(),
    cancelActive: jest.fn(),
    findOwnerEmail: jest.fn(),
    findSavedHandle: jest.fn(),
    recoverStale: jest.fn(),
    ...overrides,
  };
}

describe('compareReports', () => {
  it('computes raw scalar deltas and directions including nulls across metric groups', () => {
    const base = structuredClone(makeReport(baseId));
    const target = structuredClone(makeReport(targetId));
    base.activityMetrics.submissionCount = 10;
    target.activityMetrics.submissionCount = 15;
    base.activityMetrics.acceptedSubmissionCount = 5;
    target.activityMetrics.acceptedSubmissionCount = 3;
    base.activityMetrics.uniqueProblemsSolved = 2;
    target.activityMetrics.uniqueProblemsSolved = 2;
    base.activityMetrics.submissionAcceptanceRate = 0.5;
    target.activityMetrics.submissionAcceptanceRate = null;
    base.activityMetrics.uniqueProblemSolveRate = null;
    target.activityMetrics.uniqueProblemSolveRate = 0.75;
    base.performanceMetrics.averageSolveDurationSeconds = 100;
    target.performanceMetrics.averageSolveDurationSeconds = 75;
    base.consistencyMetrics.activeDayRatio = 0.5;
    target.consistencyMetrics.activeDayRatio = 0.5;

    const result = compareReports(base, target);

    expect(result.scalar.activityMetrics.submissionCount).toEqual({
      base: 10,
      target: 15,
      delta: 5,
      direction: 'up',
    });
    expect(result.scalar.activityMetrics.acceptedSubmissionCount).toEqual({
      base: 5,
      target: 3,
      delta: -2,
      direction: 'down',
    });
    expect(result.scalar.activityMetrics.uniqueProblemsSolved).toEqual({
      base: 2,
      target: 2,
      delta: 0,
      direction: 'same',
    });
    expect(result.scalar.activityMetrics.submissionAcceptanceRate).toEqual({
      base: 0.5,
      target: null,
      delta: null,
      direction: 'unknown',
    });
    expect(result.scalar.activityMetrics.uniqueProblemSolveRate).toEqual({
      base: null,
      target: 0.75,
      delta: null,
      direction: 'unknown',
    });
    expect(result.scalar.performanceMetrics.averageSolveDurationSeconds).toEqual({
      base: 100,
      target: 75,
      delta: -25,
      direction: 'down',
    });
    expect(result.scalar.performanceMetrics.contestCount).toMatchObject({
      base: 0,
      target: 0,
      delta: 0,
      direction: 'same',
    });
    expect(result.scalar.consistencyMetrics.activeDayRatio).toEqual({
      base: 0.5,
      target: 0.5,
      delta: 0,
      direction: 'same',
    });
    expect(Object.keys(result.scalar.activityMetrics).sort())
      .toEqual(Object.keys(base.activityMetrics).sort());
    expect(Object.keys(result.scalar.performanceMetrics).sort())
      .toEqual(Object.keys(base.performanceMetrics).sort());
    expect(Object.keys(result.scalar.consistencyMetrics).sort())
      .toEqual(Object.keys(base.consistencyMetrics).sort());
  });

  it('unions sorted collection keys and labels added, removed, changed, and unchanged items', () => {
    const base = structuredClone(makeReport(baseId));
    const target = structuredClone(makeReport(targetId));
    const topic = (tag: string, submissionCount = 1) => ({
      tag,
      submissionCount,
      acceptedSubmissionCount: submissionCount,
      uniqueProblemsAttempted: 1,
      uniqueProblemsSolved: 1,
      solveRate: 1,
    });
    const difficulty = (label: string, attemptedProblems = 1) => ({
      label,
      minRating: null,
      maxRatingExclusive: null,
      isUnrated: false,
      attemptedProblems,
      solvedProblems: attemptedProblems,
      solveRate: 1,
    });
    const language = (name: string, submissionCount = 1) => ({
      language: name,
      submissionCount,
      acceptedSubmissionCount: submissionCount,
      uniqueProblemsSolved: 1,
      submissionAcceptanceRate: 1,
    });
    const rating = (contestId: number, change = 10) => ({
      contestId,
      contestName: `Round ${contestId}`,
      date: '2024-01-01T00:00:00.000Z',
      ratingBefore: 1500,
      ratingAfter: 1500 + change,
      change,
    });

    base.topicStatistics = [topic('a'), topic('b'), topic('c')];
    target.topicStatistics = [topic('b', 2), topic('c'), topic('d')];
    base.difficultyStatistics = [difficulty('800-999'), difficulty('unrated')];
    target.difficultyStatistics = [difficulty('800-999', 2)];
    base.languageStatistics = [language('C++'), language('Python')];
    target.languageStatistics = [language('C++'), language('Rust')];
    base.ratingProgression = [rating(10), rating(20)];
    target.ratingProgression = [rating(10, 20), rating(30)];

    const result = compareReports(base, target);

    expect(result.collections.topicStatistics).toEqual([
      { key: 'a', base: topic('a'), target: null, status: 'removed' },
      { key: 'b', base: topic('b'), target: topic('b', 2), status: 'changed' },
      { key: 'c', base: topic('c'), target: topic('c'), status: 'unchanged' },
      { key: 'd', base: null, target: topic('d'), status: 'added' },
    ]);
    expect(result.collections.difficultyStatistics).toEqual([
      { key: '800-999', base: difficulty('800-999'), target: difficulty('800-999', 2), status: 'changed' },
      { key: 'unrated', base: difficulty('unrated'), target: null, status: 'removed' },
    ]);
    expect(result.collections.languageStatistics).toEqual([
      { key: 'C++', base: language('C++'), target: language('C++'), status: 'unchanged' },
      { key: 'Python', base: language('Python'), target: null, status: 'removed' },
      { key: 'Rust', base: null, target: language('Rust'), status: 'added' },
    ]);
    expect(result.collections.ratingProgression).toEqual([
      { key: '10', base: rating(10), target: rating(10, 20), status: 'changed' },
      { key: '20', base: rating(20), target: null, status: 'removed' },
      { key: '30', base: null, target: rating(30), status: 'added' },
    ]);
  });
});

describe('compareAnalysesQuerySchema', () => {
  it('requires distinct UUID analysis IDs and rejects extra keys', () => {
    expect(compareAnalysesQuerySchema.parse({ baseId, targetId })).toEqual({ baseId, targetId });
    expect(compareAnalysesQuerySchema.safeParse({ baseId, targetId: baseId }).success).toBe(false);
    expect(compareAnalysesQuerySchema.safeParse({ baseId: 'bad', targetId }).success).toBe(false);
    expect(compareAnalysesQuerySchema.safeParse({ baseId, targetId, extra: 'x' }).success).toBe(false);
  });
});

describe('AnalysisHistoryService.compare', () => {
  it('returns deterministic comparison metadata for distinct selections and unordered records', async () => {
    const baseRecord = makeRecord(baseId, {
      selection: { contestIds: [10] },
      createdAt: '2026-01-04T10:15:00.000Z',
    });
    const targetRecord = makeRecord(targetId, {
      codeforcesUsername: 'Tourist',
      selection: { dateRange: { from: '2024-01-01', to: '2024-01-02' } },
      createdAt: '2026-01-01T10:15:00.000Z',
    });
    const baseReport = baseRecord.fullContent as AnalysisReportV1;
    const targetReport = targetRecord.fullContent as AnalysisReportV1;
    const repo = repository({
      findOwned: jest.fn(async (id: string) => (id === baseId ? baseRecord : targetRecord)),
    });
    const service = new AnalysisHistoryService(repo);

    const result = await service.compare(userId, baseId, targetId);

    expect(repo.findOwned).toHaveBeenCalledWith(baseId, userId);
    expect(repo.findOwned).toHaveBeenCalledWith(targetId, userId);
    expect(result).toEqual({
      base: {
        analysisId: baseId,
        codeforcesUsername: 'tourist',
        createdAt: baseRecord.createdAt,
        selection: { contestIds: [10] },
        schemaVersion: '1.0.0',
        metricVersion: '1.0.0',
      },
      target: {
        analysisId: targetId,
        codeforcesUsername: 'Tourist',
        createdAt: targetRecord.createdAt,
        selection: { dateRange: { from: '2024-01-01', to: '2024-01-02' } },
        schemaVersion: '1.0.0',
        metricVersion: '1.0.0',
      },
      ...compareReports(baseReport, targetReport),
    });
  });

  it('rejects identical IDs, missing or unowned analyses, and incomplete analyses', async () => {
    const repo = repository();
    const service = new AnalysisHistoryService(repo);

    await expect(service.compare(userId, baseId, baseId))
      .rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    expect(repo.findOwned).not.toHaveBeenCalled();

    repo.findOwned = jest.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeRecord(targetId));
    await expect(service.compare(userId, baseId, targetId))
      .rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    repo.findOwned = jest.fn()
      .mockResolvedValueOnce(makeRecord(baseId, { status: 'processing' }))
      .mockResolvedValueOnce(makeRecord(targetId));
    await expect(service.compare(userId, baseId, targetId))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_NOT_COMPLETED' });

    repo.findOwned = jest.fn()
      .mockResolvedValueOnce(makeRecord(baseId))
      .mockResolvedValueOnce(makeRecord(targetId, { status: 'failed' }));
    await expect(service.compare(userId, baseId, targetId))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_NOT_COMPLETED' });
  });

  it('rejects handle mismatches and incompatible report versions', async () => {
    const mismatchRepository = repository({
      findOwned: jest.fn(async (id: string) => (
        id === baseId
          ? makeRecord(baseId)
          : makeRecord(targetId, { codeforcesUsername: 'other_user' })
      )),
    });
    await expect(new AnalysisHistoryService(mismatchRepository).compare(userId, baseId, targetId))
      .rejects.toMatchObject({ status: 422, code: 'COMPARE_HANDLE_MISMATCH' });

    const otherSchemaReport = { ...makeReport(targetId), schemaVersion: '2.0.0' };
    const schemaMismatchRepository = repository({
      findOwned: jest.fn(async (id: string) => (
        id === baseId
          ? makeRecord(baseId)
          : makeRecord(targetId, { fullContent: otherSchemaReport })
      )),
    });
    await expect(new AnalysisHistoryService(schemaMismatchRepository).compare(userId, baseId, targetId))
      .rejects.toMatchObject({ status: 422, code: 'COMPARE_INCOMPATIBLE' });

    const targetReport = makeReport(targetId);
    const otherMetricReport = {
      ...targetReport,
      metadata: { ...targetReport.metadata, metricVersion: '2.0.0' },
    };
    const metricMismatchRepository = repository({
      findOwned: jest.fn(async (id: string) => (
        id === baseId
          ? makeRecord(baseId)
          : makeRecord(targetId, { fullContent: otherMetricReport })
      )),
    });
    await expect(new AnalysisHistoryService(metricMismatchRepository).compare(userId, baseId, targetId))
      .rejects.toMatchObject({ status: 422, code: 'COMPARE_INCOMPATIBLE' });

    const invalidStoredRepository = repository({
      findOwned: jest.fn(async (id: string) => (
        id === baseId
          ? makeRecord(baseId, { fullContent: null })
          : makeRecord(targetId)
      )),
    });
    await expect(new AnalysisHistoryService(invalidStoredRepository).compare(userId, baseId, targetId))
      .rejects.toMatchObject({ code: 'STORED_REPORT_INVALID' });
  });
});
