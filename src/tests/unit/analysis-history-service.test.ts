import { AnalysisHistoryService } from '../../modules/analysis/analysis-history.service';
import type { AnalysisRepository } from '../../modules/analysis/analysis.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const record = {
  id: analysisId,
  userId,
  codeforcesUsername: 'tourist',
  selection: null,
  status: 'processing' as const,
  fullContent: null,
  errorCode: null,
  startedAt: '2026-01-03T10:15:00.000Z',
  completedAt: null,
  createdAt: '2026-01-03T10:15:00.000Z',
};

describe('AnalysisHistoryService', () => {
  it('paginates with an opaque stable cursor and does not expose ownership IDs', async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn(),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn(),
      listOwned: jest.fn().mockResolvedValue({
        entries: [record],
        hasMore: true,
      }),
      findOwned: jest.fn(),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const service = new AnalysisHistoryService(repository);

    const result = await service.list(userId, { limit: 1 });
    const decoded = JSON.parse(Buffer.from(result.nextCursor!, 'base64url').toString('utf8'));

    expect(result.analyses).toEqual([{
      id: analysisId,
      codeforcesUsername: 'tourist',
  selection: null,
      status: 'processing',
      startedAt: record.startedAt,
      completedAt: null,
      createdAt: record.createdAt,
    }]);
    expect(result.analyses[0]).not.toHaveProperty('userId');
    expect(decoded).toEqual({ id: analysisId, createdAt: record.createdAt });
    expect(repository.listOwned).toHaveBeenCalledWith(userId, 1, undefined);
  });

  it('conceals analyses owned by other users and rejects malformed cursors', async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn(),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn(),
      listOwned: jest.fn(),
      findOwned: jest.fn().mockResolvedValue(null),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const service = new AnalysisHistoryService(repository);

    await expect(service.get(userId, analysisId)).rejects.toMatchObject({ status: 404 });
    await expect(service.list(userId, { limit: 20, cursor: 'bad-cursor' }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
