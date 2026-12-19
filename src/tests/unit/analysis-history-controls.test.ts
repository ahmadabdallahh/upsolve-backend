import { AnalysisService } from '../../modules/analysis/analysis.service';
import { AnalysisHistoryService } from '../../modules/analysis/analysis-history.service';
import type { AnalysisRecord, AnalysisRepository } from '../../modules/analysis/analysis.types';
import {
  bulkDeleteAnalysesSchema,
  listAnalysesQuerySchema,
} from '../../modules/analysis/analysis.validation';
import { mailDeliveryStub } from '../helpers/fakes';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const otherId = 'b1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

const record: AnalysisRecord = {
  id: analysisId,
  userId,
  codeforcesUsername: 'Tourist',
  selection: { dateRange: { from: '2024-01-01', to: '2024-01-02' } },
  status: 'completed',
  fullContent: null,
  errorCode: null,
  startedAt: '2026-01-03T10:15:00.000Z',
  completedAt: '2026-01-03T10:16:00.000Z',
  createdAt: '2026-01-03T10:15:00.000Z',
};

function repository(overrides: Partial<AnalysisRepository> = {}): AnalysisRepository {
  return {
    createAndStart: jest.fn(),
    markCancelled: jest.fn(),
    markFailed: jest.fn(),
    complete: jest.fn(),
    listOwned: jest.fn(),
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

describe('analysis history query controls', () => {
  it('validates status and trims handle filters', () => {
    expect(listAnalysesQuerySchema.parse({
      limit: '10',
      status: 'failed',
      handle: ' Tourist ',
    })).toEqual({
      limit: 10,
      status: 'failed',
      handle: 'Tourist',
    });
    expect(listAnalysesQuerySchema.safeParse({ status: 'unknown' }).success).toBe(false);
    expect(listAnalysesQuerySchema.safeParse({ handle: 'ab' }).success).toBe(false);
    expect(listAnalysesQuerySchema.safeParse({ extra: 'x' }).success).toBe(false);
  });

  it('forwards filters to the repository and preserves selection in results', async () => {
    const repo = repository({
      listOwned: jest.fn().mockResolvedValue({ entries: [record], hasMore: false }),
    });
    const service = new AnalysisHistoryService(repo);

    const result = await service.list(userId, {
      limit: 5,
      status: 'completed',
      handle: '  tourist  ',
    });

    expect(repo.listOwned).toHaveBeenCalledWith(userId, 5, undefined, {
      status: 'completed',
      handle: 'tourist',
    });
    expect(result.analyses).toEqual([{
      id: analysisId,
      codeforcesUsername: 'Tourist',
      selection: { dateRange: { from: '2024-01-01', to: '2024-01-02' } },
      status: 'completed',
      startedAt: record.startedAt,
      completedAt: record.completedAt,
      createdAt: record.createdAt,
    }]);
  });

  it('exposes selection on status and get responses including null legacy selection', async () => {
    const legacy = {
      ...record,
      selection: null,
      status: 'processing' as const,
      fullContent: null,
      completedAt: null,
    };
    const repo = repository({ findOwned: jest.fn().mockResolvedValue(legacy) });
    const service = new AnalysisHistoryService(repo);

    await expect(service.status(userId, analysisId)).resolves.toMatchObject({
      id: analysisId,
      selection: null,
    });
    await expect(service.get(userId, analysisId)).resolves.toMatchObject({
      id: analysisId,
      selection: null,
      fullContent: null,
    });
  });
});

describe('bulk delete controls', () => {
  it('validates non-empty, unique, bounded UUID arrays and rejects extra keys', () => {
    expect(bulkDeleteAnalysesSchema.parse({ analysisIds: [analysisId, otherId] }))
      .toEqual({ analysisIds: [analysisId, otherId] });
    expect(bulkDeleteAnalysesSchema.safeParse({ analysisIds: [] }).success).toBe(false);
    expect(bulkDeleteAnalysesSchema.safeParse({ analysisIds: [analysisId, analysisId] }).success)
      .toBe(false);
    expect(bulkDeleteAnalysesSchema.safeParse({ analysisIds: ['not-a-uuid'] }).success).toBe(false);
    expect(bulkDeleteAnalysesSchema.safeParse({
      analysisIds: Array.from({ length: 101 }, (_, index) => (
        `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
      )),
    }).success).toBe(false);
    expect(bulkDeleteAnalysesSchema.safeParse({
      analysisIds: [analysisId],
      extra: true,
    }).success).toBe(false);
  });

  it('returns deleted IDs and maps not-found and processing outcomes', async () => {
    const deletedRepo = repository({
      bulkDeleteOwned: jest.fn().mockResolvedValue('deleted'),
    });
    const service = new AnalysisHistoryService(deletedRepo);
    await expect(service.bulkDelete(userId, [otherId, analysisId]))
      .resolves.toEqual([otherId, analysisId]);
    expect(deletedRepo.bulkDeleteOwned).toHaveBeenCalledWith(userId, [otherId, analysisId]);

    const missingRepo = repository({
      bulkDeleteOwned: jest.fn().mockResolvedValue('not_found'),
    });
    await expect(new AnalysisHistoryService(missingRepo).bulkDelete(userId, [analysisId]))
      .rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    const processingRepo = repository({
      bulkDeleteOwned: jest.fn().mockResolvedValue('processing'),
    });
    await expect(new AnalysisHistoryService(processingRepo).bulkDelete(userId, [analysisId]))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_IN_PROGRESS' });
  });
});

describe('AnalysisService selection flow', () => {
  it('passes create selection to the repository and preserves retry selection', async () => {
    const retried = {
      ...record,
      id: otherId,
      status: 'processing' as const,
      fullContent: null,
    };
    const repo = repository({
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record, created: true }),
      findOwned: jest.fn().mockResolvedValue({ ...record, status: 'failed' }),
      createRetry: jest.fn().mockResolvedValue({ outcome: 'created', record: retried, created: true }),
    });
    const service = new AnalysisService(repo, { run: jest.fn() }, mailDeliveryStub());

    await service.create(userId, 'Tourist', 'key', record.selection!);
    expect(repo.createAndStart).toHaveBeenCalledWith(
      userId,
      'Tourist',
      'key',
      record.selection,
    );

    await expect(service.retry(userId, analysisId, 'retry-key')).resolves.toMatchObject({
      record: retried,
    });
    expect(repo.createRetry).toHaveBeenCalledWith(
      userId,
      expect.objectContaining({ id: analysisId, selection: record.selection }),
      'retry-key',
    );
  });
});
