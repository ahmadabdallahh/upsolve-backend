import { AnalysisService } from '../../modules/analysis/analysis.service';
import type { AnalysisRecord, AnalysisRepository } from '../../modules/analysis/analysis.types';
import { AnalysisShareService } from '../../modules/analysis/analysis-share.service';
import { AnalysisHistoryService } from '../../modules/analysis/analysis-history.service';
import { mailDeliveryStub } from '../helpers/fakes';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const record: AnalysisRecord = {
  id: 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
  userId,
  codeforcesUsername: 'tourist',
  selection: null,
  status: 'failed',
  fullContent: null,
  errorCode: 'ANALYSIS_FAILED',
  startedAt: '2026-01-03T10:15:00.000Z',
  completedAt: null,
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

describe('AnalysisService control flows', () => {
  it('uses the saved Codeforces handle when handle is omitted', async () => {
    const repo = repository({
      findSavedHandle: jest.fn().mockResolvedValue('saved_user'),
      createAndStart: jest.fn().mockResolvedValue({
        outcome: 'created',
        record: { ...record, codeforcesUsername: 'saved_user' },
        created: true,
      }),
    });
    const service = new AnalysisService(repo, { run: jest.fn() }, mailDeliveryStub());

    await service.create(userId);
    expect(repo.createAndStart).toHaveBeenCalledWith(userId, 'saved_user', undefined);
  });

  it('rejects create when no handle is supplied and none is saved', async () => {
    const repo = repository({ findSavedHandle: jest.fn().mockResolvedValue(null) });
    const service = new AnalysisService(repo, { run: jest.fn() }, mailDeliveryStub());

    await expect(service.create(userId)).rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
  });

  it('retries only failed or cancelled analyses into a new linked analysis', async () => {
    const retried = { ...record, id: 'b1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c', status: 'processing' as const };
    const repo = repository({
      findOwned: jest.fn().mockResolvedValue(record),
      createRetry: jest.fn().mockResolvedValue({ outcome: 'created', record: retried, created: true }),
    });
    const service = new AnalysisService(repo, { run: jest.fn() }, mailDeliveryStub());

    await expect(service.retry(userId, record.id, 'retry-key')).resolves.toMatchObject({ record: retried });
    expect(repo.createRetry).toHaveBeenCalledWith(userId, record, 'retry-key');

    repo.findOwned = jest.fn().mockResolvedValue({ ...record, status: 'completed' });
    await expect(service.retry(userId, record.id))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_NOT_RETRYABLE' });
  });

  it('resumes a stale processing analysis through the pipeline', async () => {
    const complete = jest.fn().mockResolvedValue('2026-01-03T10:16:00.000Z');
    const repo = repository({
      complete,
      findOwnerEmail: jest.fn().mockResolvedValue('coder@example.com'),
    });
    const pipeline = {
      run: jest.fn().mockResolvedValue({ schemaVersion: '1.0.0' }),
    };
    const service = new AnalysisService(repo, pipeline, mailDeliveryStub());

    await service.resume({ ...record, status: 'processing', errorCode: null });

    expect(pipeline.run).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('cancels active analyses and rejects terminal analyses', async () => {
    const repo = repository({
      findOwned: jest.fn().mockResolvedValue({ ...record, status: 'processing' }),
      cancelActive: jest.fn().mockResolvedValue('cancelled'),
    });
    const service = new AnalysisService(repo, { run: jest.fn() }, mailDeliveryStub());
    const controller = new AbortController();
    service.registerController(record.id, controller);

    await service.cancel(userId, record.id);
    expect(controller.signal.aborted).toBe(true);

    repo.findOwned = jest.fn().mockResolvedValue({ ...record, status: 'completed' });
    await expect(service.cancel(userId, record.id))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_NOT_ACTIVE' });
  });
});

describe('AnalysisShareService', () => {
  it('requires completed analysis and returns a revocable public view', async () => {
    const completed: AnalysisRecord = {
      ...record,
      status: 'completed',
      errorCode: null,
      completedAt: '2026-01-03T10:16:00.000Z',
      fullContent: null,
    };
    const shares = {
      createOrGet: jest.fn().mockResolvedValue({
        analysisId: record.id,
        token: 'token',
        createdAt: '2026-01-03T10:16:00.000Z',
        expiresAt: '2026-04-03T10:16:00.000Z',
      }),
      findByAnalysisId: jest.fn().mockResolvedValue(null),
      revoke: jest.fn().mockResolvedValue(undefined),
      findByToken: jest.fn().mockResolvedValue({ ...completed, fullContent: null }),
    };
    const service = new AnalysisShareService(
      { findOwned: jest.fn().mockResolvedValue(completed) },
      shares,
    );

    await expect(service.create(userId, record.id)).resolves.toMatchObject({
      token: 'token',
      path: '/api/v1/shared/token',
      createdAt: '2026-01-03T10:16:00.000Z',
      expiresAt: '2026-04-03T10:16:00.000Z',
    });
    await expect(service.get(userId, record.id)).resolves.toBeNull();
    shares.findByAnalysisId.mockResolvedValueOnce({
      analysisId: record.id,
      token: 'token',
      createdAt: '2026-01-03T10:16:00.000Z',
      expiresAt: '2026-04-03T10:16:00.000Z',
    });
    await expect(service.get(userId, record.id)).resolves.toEqual({
      analysisId: record.id,
      token: 'token',
      path: '/api/v1/shared/token',
      createdAt: '2026-01-03T10:16:00.000Z',
      expiresAt: '2026-04-03T10:16:00.000Z',
    });
    await service.revoke(userId, record.id);
    expect(shares.revoke).toHaveBeenCalledWith(record.id);

    const missing = new AnalysisShareService(
      { findOwned: jest.fn().mockResolvedValue(null) },
      shares,
    );
    await expect(missing.get(userId, record.id))
      .rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    const failing = new AnalysisShareService(
      { findOwned: jest.fn().mockResolvedValue(record) },
      shares,
    );
    await expect(failing.create(userId, record.id))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_NOT_COMPLETED' });
    await expect(failing.get(userId, record.id))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_NOT_COMPLETED' });
  });
});

describe('AnalysisHistoryService status and export', () => {
  it('returns polling status and requires completed analysis for export', async () => {
    const repo = repository({ findOwned: jest.fn().mockResolvedValue(record) });
    const service = new AnalysisHistoryService(repo);

    await expect(service.status(userId, record.id)).resolves.toMatchObject({
      id: record.id,
      status: 'failed',
      errorCode: 'ANALYSIS_FAILED',
    });
    await expect(service.export(userId, record.id, 'csv'))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_NOT_COMPLETED' });
  });
});
