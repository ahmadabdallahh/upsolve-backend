import { AnalysisPipeline } from '../../modules/analysis/analysis.pipeline';
import { AnalysisSectionRunner } from '../../modules/analysis/analysis.section-runner';
import type { AnalysisRecord } from '../../modules/analysis/analysis.types';
import type { AnalysisSelection } from '../../modules/analysis/analysis.selection';
import {
  analysisSelectionSchema,
  applyAnalysisSelection,
  selectionDateRangeSeconds,
} from '../../modules/analysis/analysis.selection';
import { createAnalysisSchema } from '../../modules/analysis/analysis.validation';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import type { AnalysisInterpreter, AnalysisSections } from '../../modules/ai/ai.types';
import type { CodeforcesClient } from '../../modules/codeforces/codeforces.client';
import type {
  NormalizedProfile,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../../modules/codeforces/normalizer';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const record: AnalysisRecord = {
  id: 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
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

const profile: NormalizedProfile = {
  handle: 'tourist',
  rank: null,
  maxRank: null,
  rating: null,
  maxRating: null,
  contribution: null,
  friendOfCount: null,
  registrationTimeSeconds: null,
};

const sections: AnalysisSections = {
  performance: { summary: 'There is not enough performance data.', observations: [] },
  topics: { summary: 'There is not enough topic data.', insights: [] },
  difficulty: { summary: 'There is not enough difficulty data.', insights: [] },
  consistency: { summary: 'There is not enough consistency data.', observations: [] },
  recommendations: { items: [] },
};

const populatedSections: AnalysisSections = {
  performance: {
    summary: 'Selected activity was summarized.',
    observations: [{
      metricPath: 'activityMetrics.submissionCount',
      observation: 'Selected submissions were counted.',
    }],
  },
  topics: { summary: 'Selected topics were summarized.', insights: [] },
  difficulty: {
    summary: 'Selected difficulty was summarized.',
    insights: [{
      bucket: '800-999',
      classification: 'mixed',
      explanation: 'Selected submissions belong to this bucket.',
    }],
  },
  consistency: {
    summary: 'Selected consistency was summarized.',
    observations: [{
      metricPath: 'consistencyMetrics.activeDays',
      observation: 'Active days were counted.',
    }],
  },
  recommendations: { items: [] },
};

function seconds(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

function submission(
  id: number,
  contestId: number | null,
  creationTimeSeconds: number,
): NormalizedSubmission {
  return {
    id,
    creationTimeSeconds,
    contestId,
    problemIndex: 'A',
    problemIdentity: contestId === null ? null : `${contestId}:A`,
    rating: 800,
    tags: ['math'],
    verdict: 'accepted',
    language: 'GNU C++20',
    participantType: null,
  };
}

function ratingChange(
  contestId: number,
  ratingUpdateTimeSeconds: number,
): NormalizedRatingChange {
  return {
    contestId,
    contestName: `Round ${contestId}`,
    date: new Date(ratingUpdateTimeSeconds * 1000).toISOString(),
    ratingUpdateTimeSeconds,
    ratingBefore: 1500,
    ratingAfter: 1600,
    change: 100,
    rank: null,
  };
}

function createPipeline(
  codeforces: CodeforcesClient,
  interpreter: AnalysisInterpreter = {
    async generateSection(section) {
      return {
        content: sections[section],
        provider: 'google-genai',
        model: 'gemini-test',
        promptVersion: '1.1.0',
      };
    },
  },
): AnalysisPipeline {
  return new AnalysisPipeline(
    codeforces,
    new DeterministicAnalysisEngine(),
    new AnalysisSectionRunner(interpreter),
    () => new Date('2026-01-03T10:16:00.000Z'),
  );
}

describe('analysis selection schema', () => {
  it('accepts and sorts unique positive contest IDs', () => {
    expect(analysisSelectionSchema.parse({ contestIds: [20, 10, 15] })).toEqual({
      contestIds: [10, 15, 20],
    });
    expect(analysisSelectionSchema.safeParse({ contestIds: [1] }).success).toBe(true);
  });

  it('rejects invalid contest ID selections', () => {
    expect(analysisSelectionSchema.safeParse({ contestIds: [] }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({ contestIds: [1, 1] }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({ contestIds: [0] }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({ contestIds: [-1] }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({ contestIds: [1.5] }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({ contestIds: [Number.MAX_SAFE_INTEGER + 1] }).success)
      .toBe(false);
    expect(analysisSelectionSchema.safeParse({
      contestIds: Array.from({ length: 101 }, (_, index) => index + 1),
    }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({ contestIds: [1], extra: true }).success).toBe(false);
  });

  it('validates real UTC calendar date ranges', () => {
    expect(analysisSelectionSchema.parse({
      dateRange: { from: '2024-02-29', to: '2024-02-29' },
    })).toEqual({ dateRange: { from: '2024-02-29', to: '2024-02-29' } });
    expect(analysisSelectionSchema.safeParse({
      dateRange: { from: '2023-02-29', to: '2023-03-01' },
    }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({
      dateRange: { from: '2024-04-31', to: '2024-05-01' },
    }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({
      dateRange: { from: '2024-1-01', to: '2024-01-02' },
    }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({
      dateRange: { from: '2024-01-02', to: '2024-01-01' },
    }).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({
      dateRange: { from: '2024-01-01', to: '2024-01-02', extra: true },
    }).success).toBe(false);
  });

  it('rejects mixed or empty selection objects and accepts selection in create requests', () => {
    expect(analysisSelectionSchema.safeParse({}).success).toBe(false);
    expect(analysisSelectionSchema.safeParse({
      contestIds: [1],
      dateRange: { from: '2024-01-01', to: '2024-01-02' },
    }).success).toBe(false);

    const parsed = createAnalysisSchema.parse({
      codeforcesUsername: 'tourist',
      selection: { contestIds: [20, 10] },
    });
    expect(parsed.selection).toEqual({ contestIds: [10, 20] });
    expect(createAnalysisSchema.safeParse({
      codeforcesUsername: 'tourist',
      selection: { contestIds: [1, 1] },
    }).success).toBe(false);
  });
});

describe('analysis selection helpers', () => {
  it('filters submissions and rating changes by contest IDs', () => {
    const selected = applyAnalysisSelection(
      { contestIds: [10] },
      [
        submission(1, 10, 100),
        submission(2, 20, 200),
        submission(3, null, 300),
      ],
      [ratingChange(10, 100), ratingChange(20, 200)],
    );
    expect(selected.submissions.map(({ id }) => id)).toEqual([1]);
    expect(selected.ratingChanges.map(({ contestId }) => contestId)).toEqual([10]);
  });

  it('filters by inclusive UTC days with an exclusive next-day boundary', () => {
    const bounds = selectionDateRangeSeconds({ from: '2024-01-01', to: '2024-01-02' });
    expect(bounds).toEqual({
      startInclusiveSeconds: seconds('2024-01-01T00:00:00.000Z'),
      endExclusiveSeconds: seconds('2024-01-03T00:00:00.000Z'),
    });

    const selected = applyAnalysisSelection(
      { dateRange: { from: '2024-01-01', to: '2024-01-02' } },
      [
        submission(1, 1, seconds('2023-12-31T23:59:59.000Z')),
        submission(2, 1, seconds('2024-01-01T00:00:00.000Z')),
        submission(3, 1, seconds('2024-01-02T23:59:59.000Z')),
        submission(4, 1, seconds('2024-01-03T00:00:00.000Z')),
      ],
      [
        ratingChange(1, seconds('2024-01-01T12:00:00.000Z')),
        ratingChange(2, seconds('2024-01-03T00:00:00.000Z')),
      ],
    );
    expect(selected.submissions.map(({ id }) => id)).toEqual([2, 3]);
    expect(selected.ratingChanges.map(({ contestId }) => contestId)).toEqual([1]);
  });
});

describe('AnalysisPipeline selection filtering', () => {
  it('feeds only selected contest data to deterministic metrics, AI, and metadata counts', async () => {
    const codeforces: CodeforcesClient = {
      getUserInfo: jest.fn().mockResolvedValue(profile),
      getUserRating: jest.fn().mockResolvedValue([ratingChange(10, 100), ratingChange(20, 200)]),
      getUserStatus: jest.fn().mockResolvedValue([
        submission(1, 10, 100),
        submission(2, 20, 200),
        submission(3, null, 300),
      ]),
    };
    const inputs: unknown[] = [];
    const interpreter: AnalysisInterpreter = {
      async generateSection(section, input) {
        inputs.push(input);
        return {
          content: populatedSections[section],
          provider: 'google-genai',
          model: 'gemini-test',
          promptVersion: '1.1.0',
        };
      },
    };
    const pipeline = createPipeline(codeforces, interpreter);

    const report = await pipeline.run(
      { ...record, selection: { contestIds: [10] } },
      new AbortController().signal,
      { progress: jest.fn(), section: jest.fn() },
      jest.fn(),
    );

    expect(report.activityMetrics.submissionCount).toBe(1);
    expect(report.ratingProgression.map(({ contestId }) => contestId)).toEqual([10]);
    expect(report.metadata.source).toMatchObject({
      submissionsFetched: 1,
      ratingChangesFetched: 1,
    });
    expect(report.metadata.selection).toEqual({ contestIds: [10] });
    expect(inputs).toHaveLength(5);
    expect(inputs[0]).toMatchObject({
      activityMetrics: { submissionCount: 1 },
    });
  });

  it('filters date-range selections using UTC whole-day boundaries', async () => {
    const codeforces: CodeforcesClient = {
      getUserInfo: jest.fn().mockResolvedValue(profile),
      getUserRating: jest.fn().mockResolvedValue([
        ratingChange(1, seconds('2024-01-01T12:00:00.000Z')),
        ratingChange(2, seconds('2024-01-03T00:00:00.000Z')),
      ]),
      getUserStatus: jest.fn().mockResolvedValue([
        submission(1, 1, seconds('2023-12-31T23:59:59.000Z')),
        submission(2, 1, seconds('2024-01-01T00:00:00.000Z')),
        submission(3, 1, seconds('2024-01-02T23:59:59.000Z')),
        submission(4, 1, seconds('2024-01-03T00:00:00.000Z')),
      ]),
    };
    const pipeline = createPipeline(codeforces, {
      async generateSection(section) {
        return {
          content: populatedSections[section],
          provider: 'google-genai',
          model: 'gemini-test',
          promptVersion: '1.1.0',
        };
      },
    });

    const report = await pipeline.run(
      { ...record, selection: { dateRange: { from: '2024-01-01', to: '2024-01-02' } } },
      new AbortController().signal,
      { progress: jest.fn(), section: jest.fn() },
      jest.fn(),
    );

    expect(report.activityMetrics.submissionCount).toBe(2);
    expect(report.ratingProgression.map(({ contestId }) => contestId)).toEqual([1]);
    expect(report.metadata.source).toMatchObject({
      submissionsFetched: 2,
      ratingChangesFetched: 1,
    });
    expect(report.metadata.selection).toEqual({
      dateRange: { from: '2024-01-01', to: '2024-01-02' },
    });
  });

  it('throws ANALYSIS_SELECTION_EMPTY before deterministic or AI work when no submissions match', async () => {
    const codeforces: CodeforcesClient = {
      getUserInfo: jest.fn().mockResolvedValue(profile),
      getUserRating: jest.fn().mockResolvedValue([ratingChange(1, 100)]),
      getUserStatus: jest.fn().mockResolvedValue([submission(1, 10, 100)]),
    };
    let generated = 0;
    const pipeline = createPipeline(codeforces, {
      async generateSection(section) {
        generated += 1;
        return {
          content: sections[section],
          provider: 'google-genai',
          model: 'gemini-test',
          promptVersion: '1.1.0',
        };
      },
    });

    await expect(pipeline.run(
      { ...record, selection: { dateRange: { from: '2020-01-01', to: '2020-01-02' } } },
      new AbortController().signal,
      { progress: jest.fn(), section: jest.fn() },
      jest.fn(),
    )).rejects.toMatchObject({
      status: 422,
      code: 'ANALYSIS_SELECTION_EMPTY',
      message: 'The selected analysis scope contains no submissions.',
    });
    expect(codeforces.getUserInfo).toHaveBeenCalledTimes(1);
    expect(generated).toBe(0);
  });

  it('keeps unscoped empty-history analyses valid without adding selection metadata', async () => {
    const codeforces: CodeforcesClient = {
      getUserInfo: jest.fn().mockResolvedValue(profile),
      getUserRating: jest.fn().mockResolvedValue([]),
      getUserStatus: jest.fn().mockResolvedValue([]),
    };
    const pipeline = createPipeline(codeforces);

    const report = await pipeline.run(
      { ...record, selection: null } satisfies AnalysisRecord,
      new AbortController().signal,
      { progress: jest.fn(), section: jest.fn() },
      jest.fn(),
    );

    expect(report.activityMetrics.submissionCount).toBe(0);
    expect(report.metadata).not.toHaveProperty('selection');
  });

  it('accepts selection types exported by the schema', () => {
    const selection: AnalysisSelection = analysisSelectionSchema.parse({
      dateRange: { from: '2024-01-01', to: '2024-01-01' },
    });
    expect(selection).toEqual({ dateRange: { from: '2024-01-01', to: '2024-01-01' } });
  });
});
