import { AnalysisService } from '../../modules/analysis/analysis.service';
import type { AnalysisPipelinePort } from '../../modules/analysis/analysis.pipeline';
import type { AnalysisRecord, AnalysisRepository } from '../../modules/analysis/analysis.types';
import { analysisReportV1Schema } from '../../modules/analysis/engine/schemas/analysis-report.schema';
import type { AnalysisReportV1 } from '../../modules/analysis/engine/schemas/analysis-report.schema';
import type { CodeforcesClient } from '../../modules/codeforces/codeforces.client';
import type { NormalizedProblem, NormalizedSubmission } from '../../modules/codeforces/normalizer';
import { ProblemsetCache } from '../../modules/recommendations/problemset-cache';
import {
  TrainingService,
  buildTrainingSummary,
  computeTrainingStats,
  weekStartUtc,
} from '../../modules/training/training.service';
import type {
  TrainingPlan,
  TrainingPlanItem,
  TrainingRepository,
  TrainingSourceAnalysis,
} from '../../modules/training/training.types';
import { logger } from '../../utils/logger';
import { HttpError } from '../../utils/application-error';
import { mailDeliveryStub } from '../helpers/fakes';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const now = new Date('2026-01-07T12:00:00.000Z');

function makeBaseReport(): AnalysisReportV1 {
  return analysisReportV1Schema.parse({
    schemaVersion: '1.0.0',
    metadata: {
      analysisId,
      generatedAt: '2026-01-03T10:16:00.000Z',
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
    interpretations: {
      performance: { summary: 'Performance summary.', observations: [] },
      topics: { summary: 'Topics summary.', insights: [] },
      difficulty: { summary: 'Difficulty summary.', insights: [] },
      consistency: { summary: 'Consistency summary.', observations: [] },
      recommendations: { items: [] },
    },
  });
}

function makeRecommendationReport(): AnalysisReportV1 {
  return analysisReportV1Schema.parse({
    ...makeBaseReport(),
    activityMetrics: {
      submissionCount: 10,
      acceptedSubmissionCount: 5,
      failedSubmissionCount: 5,
      unjudgedSubmissionCount: 0,
      nonAcceptedSubmissionCount: 5,
      uniqueProblemsAttempted: 10,
      uniqueProblemsSolved: 5,
      activeDays: 2,
      observedDays: 10,
      submissionAcceptanceRate: 0.5,
      uniqueProblemSolveRate: 0.5,
    },
    consistencyMetrics: {
      activeDays: 2,
      observedDays: 10,
      longestActiveStreakDays: 1,
      activeDayRatio: 0.2,
      averageSubmissionsPerActiveDay: 5,
      medianDaysBetweenActiveDays: 1,
    },
    topicStatistics: [{
      tag: 'dp',
      submissionCount: 10,
      acceptedSubmissionCount: 5,
      uniqueProblemsAttempted: 10,
      uniqueProblemsSolved: 5,
      solveRate: 0.5,
    }],
    weaknesses: [{
      tag: 'dp',
      classification: 'growth_area',
      evidence: {
        attemptedProblems: 10,
        topicSolveRate: 0.5,
        overallSolveRate: 1,
        differenceFromOverall: -0.5,
      },
    }],
    interpretations: {
      performance: {
        summary: 'Performance summary.',
        observations: [{ metricPath: 'activityMetrics.submissionCount', observation: 'Ten submissions.' }],
      },
      topics: {
        summary: 'Topics summary.',
        insights: [{ tag: 'dp', classification: 'growth_area', explanation: 'DP is weak.' }],
      },
      difficulty: { summary: 'Difficulty summary.', insights: [] },
      consistency: {
        summary: 'Consistency summary.',
        observations: [{ metricPath: 'consistencyMetrics.observedDays', observation: 'Ten days.' }],
      },
      recommendations: {
        items: [
          {
            title: 'Low item',
            action: 'Low action.',
            rationale: 'Low rationale.',
            priority: 'low',
            evidenceMetricPaths: ['activityMetrics.submissionCount'],
          },
          {
            title: 'High one',
            action: 'High action.',
            rationale: 'High rationale.',
            priority: 'high',
            evidenceMetricPaths: ['topicStatistics[dp].solveRate'],
          },
          {
            title: 'High two',
            action: 'High action two.',
            rationale: 'High rationale two.',
            priority: 'high',
            evidenceMetricPaths: ['topicStatistics[dp].solveRate'],
          },
          {
            title: 'Medium item',
            action: 'Medium action.',
            rationale: 'Medium rationale.',
            priority: 'medium',
            evidenceMetricPaths: ['topicStatistics[dp].solveRate'],
          },
        ],
      },
    },
  });
}

function makeItem(overrides: Partial<TrainingPlanItem>): TrainingPlanItem {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    planId: '22222222-2222-4222-8222-222222222222',
    problemIdentity: '2000:A',
    contestId: 2000,
    problemIndex: 'A',
    title: 'Problem',
    rating: 1500,
    tags: ['dp'],
    reason: 'Reason.',
    origin: 'weak_tag',
    status: 'pending',
    completedAt: null,
    skippedAt: null,
    createdAt: '2026-01-05T00:00:00.000Z',
    ...overrides,
  };
}

function makePlan(items: TrainingPlanItem[] = []): TrainingPlan {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    userId,
    analysisId,
    handle: 'tourist',
    status: 'active',
    weekStart: '2026-01-05',
    summary: 'Weekly training plan.',
    createdAt: '2026-01-05T00:00:00.000Z',
    archivedAt: null,
    lastSyncedAt: null,
    items,
  };
}

type MockTrainingRepository = {
  [K in keyof TrainingRepository]: jest.Mock;
};

function makeRepository(
  overrides: Partial<MockTrainingRepository> = {},
): MockTrainingRepository {
  return {
    findActivePlan: jest.fn().mockResolvedValue(null),
    createActivePlan: jest.fn().mockResolvedValue(makePlan()),
    updateItemStatus: jest.fn().mockResolvedValue(null),
    markSynced: jest.fn().mockResolvedValue(null),
    listHistory: jest.fn().mockResolvedValue([]),
    listCompletedWeeks: jest.fn().mockResolvedValue([]),
    findCompletedAnalysis: jest.fn().mockResolvedValue(null),
    findSavedHandle: jest.fn().mockResolvedValue('tourist'),
    ...overrides,
  };
}

const unsolvedProblem = (contestId: number): NormalizedProblem => ({
  contestId,
  index: 'A',
  identity: `${contestId}:A`,
  title: `Unsolved Problem ${contestId}`,
  rating: 1500,
  tags: ['dp'],
  solvedCount: contestId === 2000 ? 90 : 50,
});

const catalog: NormalizedProblem[] = [
  {
    contestId: 1900,
    index: 'A',
    identity: '1900:A',
    title: 'Solved Problem',
    rating: 1500,
    tags: ['math'],
    solvedCount: 100,
  },
  ...[2000, 2001, 2002, 2003, 2004].map(unsolvedProblem),
];

const solvedSubmission: NormalizedSubmission = {
  id: 1,
  creationTimeSeconds: 1_700_000_000,
  contestId: 1900,
  problemIndex: 'A',
  problemIdentity: '1900:A',
  rating: 1500,
  tags: ['math'],
  verdict: 'accepted',
  language: 'GNU C++20',
  participantType: 'CONTESTANT',
};

function makeService(
  repository: MockTrainingRepository,
  options: {
    submissions?: NormalizedSubmission[];
    problems?: NormalizedProblem[];
  } = {},
) {
  const getUserStatus = jest.fn().mockResolvedValue(options.submissions ?? []);
  const loader = jest.fn().mockResolvedValue(options.problems ?? catalog);
  const service = new TrainingService(
    repository,
    { getUserStatus },
    new ProblemsetCache(),
    loader,
    () => now,
  );
  return { service, getUserStatus, loader };
}

function sourceAnalysis(report: AnalysisReportV1, handle = 'tourist'): TrainingSourceAnalysis {
  return { id: analysisId, codeforcesUsername: handle, fullContent: report };
}

describe('TrainingService', () => {
  it('returns null plan with zero stats and history when no active plan exists', async () => {
    const history = [{
      id: 'plan-1',
      weekStart: '2025-12-29',
      createdAt: '2025-12-29T00:00:00.000Z',
      archivedAt: '2026-01-05T00:00:00.000Z',
      totalItems: 5,
      doneItems: 3,
    }];
    const repository = makeRepository({
      listHistory: jest.fn().mockResolvedValue(history),
    });
    const { service } = makeService(repository);

    const result = await service.getPlan(userId);

    expect(result).toEqual({
      plan: null,
      stats: {
        totalItems: 0,
        doneItems: 0,
        skippedItems: 0,
        pendingItems: 0,
        completionRatio: 0,
        weeklyStreak: 0,
      },
      history,
    });
    expect(repository.listHistory).toHaveBeenCalledWith(userId, 12);
  });

  it('rejects regenerate with 422 when no completed analysis exists', async () => {
    const repository = makeRepository();
    const { service } = makeService(repository);

    await expect(service.regenerate(userId)).rejects.toMatchObject({
      status: 422,
      code: 'TRAINING_ANALYSIS_REQUIRED',
    });
    expect(repository.createActivePlan).not.toHaveBeenCalled();
  });

  it('regenerates from the latest completed analysis and excludes solved problems', async () => {
    const plan = makePlan();
    const repository = makeRepository({
      findCompletedAnalysis: jest.fn().mockResolvedValue(
        sourceAnalysis(makeBaseReport(), 'planned_handle'),
      ),
      createActivePlan: jest.fn().mockResolvedValue(plan),
      findActivePlan: jest.fn().mockResolvedValue(plan),
    });
    const { service, getUserStatus } = makeService(repository, {
      submissions: [solvedSubmission],
    });

    const result = await service.regenerate(userId);

    expect(getUserStatus).toHaveBeenCalledWith('tourist', expect.any(AbortSignal));
    expect(repository.createActivePlan).toHaveBeenCalledWith({
      userId,
      analysisId,
      handle: 'planned_handle',
      weekStart: '2026-01-05',
      summary: 'Weekly training plan.',
      items: expect.arrayContaining([{
        problemIdentity: '2000:A',
        contestId: 2000,
        problemIndex: 'A',
        title: 'Unsolved Problem 2000',
        rating: 1500,
        tags: ['dp'],
        reason: expect.any(String),
        origin: 'weak_tag',
      }]),
    }, { onlyIfNewer: true, allowSameAnalysis: true });
    expect((repository.createActivePlan as jest.Mock).mock.calls[0]?.[0].items).toHaveLength(5);
    expect(result.plan).toEqual(plan);
  });

  it('auto-generates a plan from the completed analysis when no profile handle is saved', async () => {
    const repository = makeRepository({
      findSavedHandle: jest.fn().mockResolvedValue(null),
      findCompletedAnalysis: jest.fn().mockResolvedValue(
        sourceAnalysis(makeBaseReport(), 'new_user_handle'),
      ),
    });
    const { service } = makeService(repository);

    await expect(service.generateForAnalysis(userId, analysisId)).resolves.toBeUndefined();

    expect(repository.findSavedHandle).toHaveBeenCalledWith(userId);
    expect(repository.createActivePlan).toHaveBeenCalledWith(expect.objectContaining({
      userId,
      analysisId,
      handle: 'new_user_handle',
      items: expect.any(Array),
    }), { onlyIfNewer: true });
  });

  it('wires derived missed-opportunity priorities into training selection', async () => {
    const report = makeBaseReport();
    report.ratingProgression = [{
      contestId: 2000,
      contestName: 'Round 2000',
      date: '2026-01-01T00:00:00.000Z',
      ratingBefore: 1500,
      ratingAfter: 1600,
      change: 100,
    }];
    const failedContestSubmission: NormalizedSubmission = {
      ...solvedSubmission,
      id: 99,
      contestId: 2000,
      problemIndex: 'A',
      problemIdentity: '2000:A',
      rating: 1400,
      verdict: 'failed',
      participantType: 'CONTESTANT',
    };
    const repository = makeRepository({
      findSavedHandle: jest.fn().mockResolvedValue('tourist'),
      findCompletedAnalysis: jest.fn().mockResolvedValue(sourceAnalysis(report)),
    });
    const { service } = makeService(repository, { submissions: [failedContestSubmission] });

    await service.generateForAnalysis(userId, analysisId);

    const items = (repository.createActivePlan as jest.Mock).mock.calls[0]?.[0].items as Array<{
      problemIdentity: string;
      origin: string;
      reason: string;
    }>;
    expect(items[0]).toMatchObject({
      problemIdentity: '2000:A',
      origin: 'missed_contest',
    });
    expect(items[0]?.reason.startsWith('Missed contest problem (high priority):')).toBe(true);
  });

  it('generates for a specific analysis and throws NotFoundError when it is missing', async () => {
    const repository = makeRepository();
    const { service } = makeService(repository);

    await expect(service.generateForAnalysis(userId, analysisId)).rejects.toMatchObject({
      status: 404,
    });
    expect(repository.findCompletedAnalysis).toHaveBeenCalledWith(userId, analysisId);

    repository.findCompletedAnalysis.mockResolvedValue(sourceAnalysis(makeBaseReport()));
    await service.generateForAnalysis(userId, analysisId);
    expect(repository.createActivePlan).toHaveBeenCalledWith(expect.objectContaining({
      userId,
      analysisId,
      handle: 'tourist',
    }), { onlyIfNewer: true });
  });

  it('updates item status and returns refreshed plan; missing item throws 404', async () => {
    const repository = makeRepository();
    const { service } = makeService(repository);

    await expect(service.updateItem(userId, 'item-1', 'done')).rejects.toMatchObject({ status: 404 });

    const updated = makePlan([
      makeItem({ status: 'done', completedAt: '2026-01-06T00:00:00.000Z' }),
      makeItem({ id: '33333333-3333-4333-8333-333333333333', status: 'pending' }),
    ]);
    repository.updateItemStatus.mockResolvedValue(updated);
    repository.findActivePlan.mockResolvedValue(updated);

    const result = await service.updateItem(userId, 'item-1', 'done');

    expect(repository.updateItemStatus).toHaveBeenCalledWith(userId, 'item-1', 'done');
    expect(result.plan).toEqual(updated);
    expect(result.stats).toMatchObject({
      totalItems: 2,
      doneItems: 1,
      pendingItems: 1,
      completionRatio: 0.5,
    });
  });

  it('returns the plan unchanged when sync has no active plan', async () => {
    const repository = makeRepository();
    const { service, getUserStatus } = makeService(repository);

    const result = await service.syncPlan(userId);

    expect(result.plan).toBeNull();
    expect(getUserStatus).not.toHaveBeenCalled();
    expect(repository.markSynced).not.toHaveBeenCalled();
  });

  it('sync marks only pending problems accepted after plan creation at earliest time', async () => {
    const createdAt = '2026-01-05T00:00:00.000Z';
    const planAtSeconds = Math.floor(Date.parse(createdAt) / 1000);
    const plan = makePlan([
      makeItem({ problemIdentity: '2000:A', status: 'pending' }),
      makeItem({ id: '2', problemIdentity: '2000:B', status: 'skipped' }),
      makeItem({ id: '3', problemIdentity: '2000:C', status: 'done', completedAt: '2026-01-05T01:00:00.000Z' }),
      makeItem({ id: '4', problemIdentity: '2000:D', status: 'pending' }),
    ]);
    const syncedPlan = {
      ...plan,
      lastSyncedAt: '2026-01-07T12:00:00.000Z',
      items: [
        makeItem({
          problemIdentity: '2000:A',
          status: 'done',
          completedAt: new Date((planAtSeconds + 300) * 1000).toISOString(),
        }),
        plan.items[1]!,
        plan.items[2]!,
        plan.items[3]!,
      ],
    };
    const repository = makeRepository({
      findActivePlan: jest.fn()
        .mockResolvedValueOnce(plan)
        .mockResolvedValueOnce(syncedPlan),
      markSynced: jest.fn().mockResolvedValue(syncedPlan),
    });
    const submissions: NormalizedSubmission[] = [
      {
        ...solvedSubmission,
        id: 10,
        creationTimeSeconds: planAtSeconds - 1,
        problemIdentity: '2000:A',
        verdict: 'accepted',
      },
      {
        ...solvedSubmission,
        id: 11,
        creationTimeSeconds: planAtSeconds + 300,
        problemIdentity: '2000:A',
        verdict: 'accepted',
      },
      {
        ...solvedSubmission,
        id: 12,
        creationTimeSeconds: planAtSeconds + 100,
        problemIdentity: '2000:A',
        verdict: 'accepted',
      },
      {
        ...solvedSubmission,
        id: 13,
        creationTimeSeconds: planAtSeconds + 50,
        problemIdentity: '2000:A',
        verdict: 'failed',
      },
      {
        ...solvedSubmission,
        id: 14,
        creationTimeSeconds: planAtSeconds + 60,
        problemIdentity: '9999:A',
        verdict: 'accepted',
      },
      {
        ...solvedSubmission,
        id: 15,
        creationTimeSeconds: planAtSeconds + 70,
        problemIdentity: '2000:B',
        verdict: 'accepted',
      },
      {
        ...solvedSubmission,
        id: 16,
        creationTimeSeconds: planAtSeconds + 80,
        problemIdentity: '2000:C',
        verdict: 'accepted',
      },
      {
        ...solvedSubmission,
        id: 17,
        creationTimeSeconds: planAtSeconds + 90,
        problemIdentity: null,
        verdict: 'accepted',
      },
    ];
    const { service, getUserStatus } = makeService(repository, { submissions });

    const result = await service.syncPlan(userId);

    expect(getUserStatus).toHaveBeenCalledWith('tourist', expect.any(AbortSignal));
    expect(repository.markSynced).toHaveBeenCalledWith(userId, plan.id, [
      { problemIdentity: '2000:A', completedAtSeconds: planAtSeconds + 100 },
    ]);
    expect(result.plan).toEqual(syncedPlan);
    expect(result.plan?.lastSyncedAt).toBe('2026-01-07T12:00:00.000Z');
  });

  it('sync is idempotent across repeated calls and refreshes plan state', async () => {
    const plan = makePlan([makeItem({ problemIdentity: '2000:A', status: 'pending' })]);
    const synced = makePlan([makeItem({
      problemIdentity: '2000:A',
      status: 'done',
      completedAt: '2026-01-06T00:00:00.000Z',
    })]);
    const repository = makeRepository({
      findActivePlan: jest.fn().mockResolvedValue(plan),
      markSynced: jest.fn().mockResolvedValue(synced),
    });
    repository.findActivePlan
      .mockResolvedValueOnce(plan)
      .mockResolvedValueOnce(synced)
      .mockResolvedValueOnce(synced)
      .mockResolvedValueOnce(synced);
    const submissions: NormalizedSubmission[] = [{
      ...solvedSubmission,
      creationTimeSeconds: Math.floor(Date.parse(plan.createdAt) / 1000) + 10,
      problemIdentity: '2000:A',
      verdict: 'accepted',
    }];
    const { service } = makeService(repository, { submissions });

    const first = await service.syncPlan(userId);
    const second = await service.syncPlan(userId);

    expect(first).toEqual(second);
    expect(repository.markSynced).toHaveBeenCalledTimes(2);
    expect(repository.markSynced).toHaveBeenNthCalledWith(1, userId, plan.id, [
      {
        problemIdentity: '2000:A',
        completedAtSeconds: Math.floor(Date.parse(plan.createdAt) / 1000) + 10,
      },
    ]);
    expect(repository.markSynced).toHaveBeenNthCalledWith(2, userId, plan.id, []);
  });

  it('sync maps timeout to 504 and propagates Codeforces errors', async () => {
    const plan = makePlan();
    const repository = makeRepository({
      findActivePlan: jest.fn().mockResolvedValue(plan),
    });
    const timeoutError = new Error('timeout');
    timeoutError.name = 'TimeoutError';
    const timeoutService = new TrainingService(
      repository,
      { getUserStatus: jest.fn().mockRejectedValue(timeoutError) },
      new ProblemsetCache(),
      jest.fn().mockResolvedValue(catalog),
      () => now,
    );

    await expect(timeoutService.syncPlan(userId)).rejects.toMatchObject({
      status: 504,
      code: 'CODEFORCES_TIMEOUT',
    });

    const cfError = new HttpError(502, 'CODEFORCES_UNAVAILABLE', 'down');
    const errorService = new TrainingService(
      repository,
      { getUserStatus: jest.fn().mockRejectedValue(cfError) },
      new ProblemsetCache(),
      jest.fn().mockResolvedValue(catalog),
      () => now,
    );
    await expect(errorService.syncPlan(userId)).rejects.toBe(cfError);
  });

  it('rejects manual regenerate with 422 and skips auto hook when selection is too small', async () => {
    const repository = makeRepository({
      findCompletedAnalysis: jest.fn().mockResolvedValue(sourceAnalysis(makeBaseReport())),
    });
    const { service } = makeService(repository, { problems: catalog.slice(0, 2) });

    await expect(service.regenerate(userId)).rejects.toMatchObject({
      status: 422,
      code: 'TRAINING_INSUFFICIENT_PROBLEMS',
    });
    expect(repository.createActivePlan).not.toHaveBeenCalled();

    await expect(service.generateForAnalysis(userId, analysisId)).resolves.toBeUndefined();
    expect(repository.createActivePlan).not.toHaveBeenCalled();
  });

  it('scopes regenerate to the saved handle and skips auto plans for other handles', async () => {
    const repository = makeRepository({
      findCompletedAnalysis: jest.fn().mockResolvedValue(
        sourceAnalysis(makeBaseReport(), 'other_handle'),
      ),
      findSavedHandle: jest.fn().mockResolvedValue('Tourist'),
    });
    const { service } = makeService(repository);

    await expect(service.generateForAnalysis(userId, analysisId)).resolves.toBeUndefined();
    expect(repository.findSavedHandle).toHaveBeenCalledWith(userId);
    expect(repository.createActivePlan).not.toHaveBeenCalled();

    await service.regenerate(userId);
    expect(repository.findCompletedAnalysis).toHaveBeenLastCalledWith(
      userId,
      undefined,
      'Tourist',
    );
  });

  it('rejects overlapping regenerate calls with 409 while generation is in flight', async () => {
    let resolveStatus!: (value: NormalizedSubmission[]) => void;
    const statusPromise = new Promise<NormalizedSubmission[]>((resolve) => {
      resolveStatus = resolve;
    });
    const repository = makeRepository({
      findCompletedAnalysis: jest.fn().mockResolvedValue(sourceAnalysis(makeBaseReport())),
    });
    const service = new TrainingService(
      repository,
      { getUserStatus: jest.fn().mockReturnValue(statusPromise) },
      new ProblemsetCache(),
      jest.fn().mockResolvedValue(catalog),
      () => now,
    );

    const first = service.regenerate(userId);
    await Promise.resolve();
    await expect(service.regenerate(userId)).rejects.toMatchObject({
      status: 409,
      code: 'TRAINING_GENERATION_IN_PROGRESS',
    });
    resolveStatus([]);
    await expect(first).resolves.toMatchObject({ plan: null });
  });

  it('computes weekly start, counts, ratio and weekly streak across gaps', () => {
    expect(weekStartUtc(new Date('2026-01-05T00:00:00.000Z'))).toBe('2026-01-05');
    expect(weekStartUtc(new Date('2026-01-11T23:59:59.000Z'))).toBe('2026-01-05');

    const plan = makePlan([
      makeItem({ status: 'done' }),
      makeItem({ id: '2', status: 'done' }),
      makeItem({ id: '3', status: 'skipped' }),
      makeItem({ id: '4', status: 'pending' }),
    ]);

    expect(computeTrainingStats(plan, ['2026-01-05', '2025-12-29'], now)).toEqual({
      totalItems: 4,
      doneItems: 2,
      skippedItems: 1,
      pendingItems: 1,
      completionRatio: 0.5,
      weeklyStreak: 2,
    });

    // In-progress current week with no done items keeps the prior streak alive.
    expect(computeTrainingStats(null, ['2025-12-29', '2025-12-22'], now).weeklyStreak).toBe(2);
    // A gap on the previous week ends the streak when current week is also empty.
    expect(computeTrainingStats(null, ['2025-12-22'], now).weeklyStreak).toBe(0);
    // Current week done alone starts a streak of one.
    expect(computeTrainingStats(null, ['2026-01-05'], now).weeklyStreak).toBe(1);
    // Gap between current week and older week.
    expect(computeTrainingStats(null, ['2026-01-05', '2025-12-22'], now).weeklyStreak).toBe(1);
  });

  it('builds summary from top AI recommendations and falls back when missing', () => {
    const report = makeRecommendationReport();
    expect(buildTrainingSummary(report))
      .toBe('High one: High rationale. High two: High rationale two.');

    expect(buildTrainingSummary(makeBaseReport())).toBe('Weekly training plan.');

    const weakFallback = {
      ...makeBaseReport(),
      weaknesses: [{
        tag: 'dp',
        classification: 'growth_area',
        evidence: {
          attemptedProblems: 10,
          topicSolveRate: 0.5,
          overallSolveRate: 1,
          differenceFromOverall: -0.5,
        },
      }],
    } as AnalysisReportV1;
    expect(buildTrainingSummary(weakFallback)).toBe('Weekly focus: dp.');
  });

  it('uses the refresh client for manual regenerate only', async () => {
    const plan = makePlan();
    const repository = makeRepository({
      findCompletedAnalysis: jest.fn().mockResolvedValue(sourceAnalysis(makeBaseReport())),
      createActivePlan: jest.fn().mockResolvedValue(plan),
      findActivePlan: jest.fn().mockResolvedValue(plan),
    });
    const cached = jest.fn().mockResolvedValue([]);
    const refresh = jest.fn().mockResolvedValue([]);
    const service = new TrainingService(
      repository,
      { getUserStatus: cached },
      new ProblemsetCache(),
      jest.fn().mockResolvedValue(catalog),
      () => now,
      { getUserStatus: refresh },
    );

    await service.regenerate(userId);
    expect(refresh).toHaveBeenCalledWith('tourist', expect.any(AbortSignal));
    expect(cached).not.toHaveBeenCalled();

    await service.generateForAnalysis(userId, analysisId);
    expect(cached).toHaveBeenCalledWith('tourist', expect.any(AbortSignal));
  });

  it('archives a stale active plan on GET /training/plan when the UTC week rolled over', async () => {
    const stalePlan = makePlan();
    stalePlan.weekStart = '2025-12-29';
    const archivedHistory = [{
      id: stalePlan.id,
      weekStart: stalePlan.weekStart,
      createdAt: stalePlan.createdAt,
      archivedAt: '2026-01-12T00:00:00.000Z',
      totalItems: 0,
      doneItems: 0,
    }];
    const repository = makeRepository({
      findActivePlan: jest.fn().mockResolvedValue(stalePlan),
      archiveStalePlan: jest.fn().mockResolvedValue(true),
      listHistory: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(archivedHistory),
    });
    const { service } = makeService(repository);
    const result = await service.getPlan(userId);

    expect(repository.archiveStalePlan).toHaveBeenCalledWith(userId, '2026-01-05');
    expect(result.plan).toBeNull();
    expect(result.history).toEqual(archivedHistory);
  });

  it('rejects regenerate with 409 when another instance holds the DB generation lease', async () => {
    const repository = makeRepository({
      findCompletedAnalysis: jest.fn().mockResolvedValue(sourceAnalysis(makeBaseReport())),
      acquireGenerationLease: jest.fn().mockResolvedValue(false),
      releaseGenerationLease: jest.fn().mockResolvedValue(undefined),
    });
    const { service } = makeService(repository);

    await expect(service.regenerate(userId)).rejects.toMatchObject({
      status: 409,
      code: 'TRAINING_GENERATION_IN_PROGRESS',
    });
    expect(repository.findSavedHandle).not.toHaveBeenCalled();
    expect(repository.releaseGenerationLease).not.toHaveBeenCalled();
  });

  it('persists a marker on auto generation and reschedules failed drained jobs with backoff', async () => {
    const repository = makeRepository({
      enqueueGenerationJob: jest.fn().mockResolvedValue(undefined),
      claimDueGenerationJobs: jest.fn().mockResolvedValue([
        { userId, analysisId, attempts: 1, claimToken: 'job-claim-token' },
      ]),
      rescheduleGenerationJob: jest.fn().mockResolvedValue(undefined),
      findCompletedAnalysis: jest.fn().mockRejectedValue(new Error('codeforces down')),
      acquireGenerationLease: jest.fn().mockResolvedValue(true),
      releaseGenerationLease: jest.fn().mockResolvedValue(undefined),
    });
    const { service } = makeService(repository);

    await expect(service.generateForAnalysis(userId, analysisId)).rejects.toThrow('codeforces down');
    expect(repository.enqueueGenerationJob).toHaveBeenCalledWith(userId, analysisId);
    expect(repository.rescheduleGenerationJob).toHaveBeenCalledWith(
      userId,
      analysisId,
      1,
      expect.any(Date),
    );

    await expect(service.drainPendingGenerations()).resolves.toBe(1);
    expect(repository.rescheduleGenerationJob).toHaveBeenLastCalledWith(
      userId,
      analysisId,
      2,
      expect.any(Date),
      'job-claim-token',
    );
  });

  it('does not burn attempts on busy claims and fences reschedules with the claim token', async () => {
    const repository = makeRepository({
      enqueueGenerationJob: jest.fn().mockResolvedValue(undefined),
      claimDueGenerationJobs: jest.fn().mockResolvedValue([
        { userId, analysisId, attempts: 2, claimToken: 'busy-token' },
      ]),
      rescheduleGenerationJob: jest.fn().mockResolvedValue(undefined),
      completeGenerationJob: jest.fn().mockResolvedValue(undefined),
      acquireGenerationLease: jest.fn().mockResolvedValue(false),
      releaseGenerationLease: jest.fn().mockResolvedValue(undefined),
    });
    const { service } = makeService(repository);

    await expect(service.drainPendingGenerations()).resolves.toBe(1);
    expect(repository.rescheduleGenerationJob).toHaveBeenCalledWith(
      userId,
      analysisId,
      2,
      expect.any(Date),
      'busy-token',
    );
    expect(repository.completeGenerationJob).not.toHaveBeenCalled();
  });

  it('reschedules a busy direct generation without resetting the persisted attempt budget', async () => {
    const repository = makeRepository({
      enqueueGenerationJob: jest.fn().mockResolvedValue(undefined),
      rescheduleGenerationJob: jest.fn().mockResolvedValue(undefined),
      acquireGenerationLease: jest.fn().mockResolvedValue(false),
      releaseGenerationLease: jest.fn().mockResolvedValue(undefined),
    });
    const { service } = makeService(repository);

    await expect(service.generateForAnalysis(userId, analysisId)).resolves.toBeUndefined();
    expect(repository.rescheduleGenerationJob).toHaveBeenCalledWith(
      userId,
      analysisId,
      0,
      expect.any(Date),
    );
  });

  it('increments attempts only on real failures and fences terminal completion', async () => {
    const repository = makeRepository({
      claimDueGenerationJobs: jest.fn().mockResolvedValue([
        { userId, analysisId, attempts: 2, claimToken: 'max-token' },
      ]),
      completeGenerationJob: jest.fn().mockResolvedValue(undefined),
      rescheduleGenerationJob: jest.fn().mockResolvedValue(undefined),
      findCompletedAnalysis: jest.fn().mockRejectedValue(new Error('codeforces down')),
      acquireGenerationLease: jest.fn().mockResolvedValue(true),
      releaseGenerationLease: jest.fn().mockResolvedValue(undefined),
    });
    const { service } = makeService(repository);

    await expect(service.drainPendingGenerations()).resolves.toBe(1);
    expect(repository.rescheduleGenerationJob).not.toHaveBeenCalled();
    expect(repository.completeGenerationJob).toHaveBeenCalledWith(
      userId,
      analysisId,
      'max-token',
    );
  });

  it('dedupes concurrent sync calls and aborts sync work on client disconnect', async () => {
    let rejectStatus!: (error: Error) => void;
    let capturedSignal: AbortSignal | undefined;
    const statusPromise = new Promise<NormalizedSubmission[]>((_resolve, reject) => {
      rejectStatus = reject;
    });
    const plan = makePlan([makeItem({ status: 'pending' })]);
    const repository = makeRepository({
      findActivePlan: jest.fn().mockResolvedValue(plan),
    });
    const getUserStatus = jest.fn((_handle: string, signal: AbortSignal) => {
      capturedSignal = signal;
      return statusPromise;
    });
    const service = new TrainingService(
      repository,
      { getUserStatus },
      new ProblemsetCache(),
      jest.fn().mockResolvedValue(catalog),
      () => now,
    );
    const controller = new AbortController();
    const first = service.syncPlan(userId, controller.signal);
    const second = service.syncPlan(userId);
    expect(second).toBe(first);
    controller.abort(new Error('Client disconnected.'));
    rejectStatus(Object.assign(new Error('aborted'), { name: 'AbortError' }));

    await expect(first).rejects.toMatchObject({ status: 504, code: 'CODEFORCES_TIMEOUT' });
    expect(getUserStatus).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('skips Codeforces sync during the post-sync cooldown window', async () => {
    const plan = makePlan([makeItem({ status: 'pending' })]);
    plan.lastSyncedAt = new Date(now.getTime() - 5_000).toISOString();
    const repository = makeRepository({
      findActivePlan: jest.fn().mockResolvedValue(plan),
    });
    const { service, getUserStatus } = makeService(repository);

    await service.syncPlan(userId);

    expect(getUserStatus).not.toHaveBeenCalled();
    expect(repository.markSynced).not.toHaveBeenCalled();
  });

  it('keeps training summary as single-line plain text', () => {
    const report = makeRecommendationReport();
    const item = report.interpretations.recommendations.items[0]!;
    item.title = '**Focus**\n on `dp`';
    item.rationale = 'Line\tone\nline two';
    const summary = buildTrainingSummary(report);
    expect(summary).not.toMatch(/[\n\r\t]/);
    expect(summary).not.toContain('**');
    expect(summary).not.toContain('`');
  });

  it('maps a generation timeout to 504 CODEFORCES_TIMEOUT', async () => {
    const repository = makeRepository({
      findCompletedAnalysis: jest.fn().mockResolvedValue(sourceAnalysis(makeBaseReport())),
    });
    const timeoutError = new Error('The operation was aborted due to timeout');
    timeoutError.name = 'TimeoutError';
    const service = new TrainingService(
      repository,
      { getUserStatus: jest.fn().mockRejectedValue(timeoutError) },
      new ProblemsetCache(),
      jest.fn().mockResolvedValue(catalog),
      () => now,
    );

    await expect(service.regenerate(userId)).rejects.toMatchObject({
      status: 504,
      code: 'CODEFORCES_TIMEOUT',
    });
  });
});

describe('AnalysisService training plan hook', () => {
  const record: AnalysisRecord = {
    id: analysisId,
    userId,
    codeforcesUsername: 'tourist',
    selection: null,
    status: 'processing',
    fullContent: null,
    errorCode: null,
    startedAt: '2026-01-03T10:15:00.000Z',
    completedAt: null,
    createdAt: '2026-01-03T10:15:00.000Z',
  };

  type MockAnalysisRepository = {
    [K in keyof AnalysisRepository]: jest.Mock;
  };

  function makeAnalysisRepository(): MockAnalysisRepository {
    return {
      createAndStart: jest.fn(),
      markCancelled: jest.fn(),
      markFailed: jest.fn().mockResolvedValue(true),
      complete: jest.fn().mockResolvedValue('2026-01-03T10:16:00.000Z'),
      listOwned: jest.fn(),
      findOwned: jest.fn().mockResolvedValue(null),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn().mockResolvedValue('user@example.com'),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
  }

  function makePipeline(): AnalysisPipelinePort {
    return { run: jest.fn().mockResolvedValue(makeBaseReport()) };
  }

  const events = () => ({
    progress: jest.fn(),
    section: jest.fn(),
    complete: jest.fn(),
    error: jest.fn(),
  });

  it('calls the generator after completing and swallows generator errors', async () => {
    const repository = makeAnalysisRepository();
    const generator = { generateForAnalysis: jest.fn().mockResolvedValue(undefined) };
    const service = new AnalysisService(
      repository,
      makePipeline(),
      mailDeliveryStub(),
      undefined,
      generator,
    );
    const order: string[] = [];
    const completionEvents = {
      progress: jest.fn(),
      section: jest.fn(),
      complete: jest.fn(() => order.push('complete')),
      error: jest.fn(),
    };
    generator.generateForAnalysis.mockImplementation(async () => { order.push('training'); });

    await service.process(record, userId, new AbortController().signal, completionEvents, 'req-1');

    expect(generator.generateForAnalysis).toHaveBeenCalledWith(userId, record.id);
    expect(order).toEqual(['complete', 'training']);
  });

  it('does not fail the completed analysis when training generation throws', async () => {
    const repository = makeAnalysisRepository();
    const generator = {
      generateForAnalysis: jest.fn().mockRejectedValue(new Error('codeforces down')),
    };
    const service = new AnalysisService(
      repository,
      makePipeline(),
      mailDeliveryStub(),
      undefined,
      generator,
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const completionEvents = events();
    let warnCalls: unknown[][] = [];

    try {
      await service.process(record, userId, new AbortController().signal, completionEvents, 'req-1');
      warnCalls = warn.mock.calls.map((call) => [...call]);
    } finally {
      warn.mockRestore();
    }

    expect(completionEvents.complete).toHaveBeenCalledTimes(1);
    expect(completionEvents.error).not.toHaveBeenCalled();
    expect(repository.markFailed).not.toHaveBeenCalled();
    expect(warnCalls).toEqual([['analysis.training_plan_failed', {
      analysisId: record.id,
      errorName: 'Error',
    }]]);
  });

  it('still completes analyses when no training generator is configured', async () => {
    const repository = makeAnalysisRepository();
    const service = new AnalysisService(repository, makePipeline(), mailDeliveryStub());
    const completionEvents = events();

    await service.process(record, userId, new AbortController().signal, completionEvents, 'req-1');

    expect(completionEvents.complete).toHaveBeenCalledTimes(1);
  });
});

// Type-only check that the fake client satisfies the service dependency.
const _codeforcesTypeCheck: Pick<CodeforcesClient, 'getUserStatus'> = {
  getUserStatus: jest.fn(),
};
void _codeforcesTypeCheck;
