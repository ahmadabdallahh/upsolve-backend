import { AnalysisService } from '../../modules/analysis/analysis.service';
import { AnalysisPipeline } from '../../modules/analysis/analysis.pipeline';
import { AnalysisSectionRunner } from '../../modules/analysis/analysis.section-runner';
import type { AnalysisInterpreter, AnalysisSections } from '../../modules/ai/ai.types';
import type { CodeforcesClient } from '../../modules/codeforces/codeforces.client';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import type { AnalysisRecord, AnalysisRepository } from '../../modules/analysis/analysis.types';
import { analysisReportV1Schema } from '../../modules/analysis/engine/schemas/analysis-report.schema';
import { mailDeliveryStub } from '../helpers/fakes';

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

const sections: AnalysisSections = {
  performance: { summary: 'There is not enough performance data.', observations: [] },
  topics: { summary: 'There is not enough topic data.', insights: [] },
  difficulty: { summary: 'There is not enough difficulty data.', insights: [] },
  consistency: { summary: 'There is not enough consistency data.', observations: [] },
  recommendations: { items: [] },
};

describe('AnalysisService', () => {
  it('rejects create when the repository finds no verified user', async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'unverified' }),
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
    };
    const service = new AnalysisService(repository, { run: jest.fn() }, mailDeliveryStub());

    await expect(service.create(userId, 'tourist'))
      .rejects.toMatchObject({ status: 403, code: 'EMAIL_VERIFICATION_REQUIRED' });
  });

  it('returns the created analysis record', async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record, created: true }),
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
    };
    const service = new AnalysisService(repository, { run: jest.fn() }, mailDeliveryStub());

    await expect(service.create(userId, 'tourist'))
      .resolves.toEqual({ record, created: true });
    expect(repository.createAndStart).toHaveBeenCalledWith(userId, 'tourist', undefined);
  });

  it('replays an idempotent request and rejects key reuse for a different handle', async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record, created: false }),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn(),
      listOwned: jest.fn(),
      findOwned: jest.fn().mockResolvedValue({ ...record, status: 'completed', completedAt: '2026-01-03T10:16:00.000Z' }),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const service = new AnalysisService(repository, { run: jest.fn() }, mailDeliveryStub());
    const events = { progress: jest.fn(), section: jest.fn(), complete: jest.fn(), error: jest.fn() };

    await expect(service.create(userId, 'tourist', 'key-1')).resolves.toEqual({ record, created: false });
    await expect(service.create(userId, 'other_user', 'key-1'))
      .rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });

    await service.replay(record, userId, new AbortController().signal, events);
    expect(events.complete).toHaveBeenCalledWith({
      analysisId: record.id,
      completedAt: '2026-01-03T10:16:00.000Z',
      reportUrl: `/api/v1/analyses/${record.id}`,
    });
  });

  it('persists the validated complete report before emitting completion', async () => {
    const order: string[] = [];
    const repository: AnalysisRepository = {
      createAndStart: jest.fn(),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn(async (_analysisId, _userId, report) => {
        analysisReportV1Schema.parse(report);
        order.push('persisted');
        return '2026-01-03T10:16:00.000Z';
      }),
      listOwned: jest.fn(),
      findOwned: jest.fn(),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const codeforces: CodeforcesClient = {
      getUserInfo: jest.fn().mockResolvedValue(profile),
      getUserRating: jest.fn().mockResolvedValue([]),
      getUserStatus: jest.fn().mockResolvedValue([]),
    };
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
    const service = new AnalysisService(repository, new AnalysisPipeline(
      codeforces,
      new DeterministicAnalysisEngine(),
      new AnalysisSectionRunner(interpreter),
      () => new Date('2026-01-03T10:16:00.000Z'),
    ), mailDeliveryStub());
    const events = {
      progress: jest.fn((data) => order.push(`progress:${data.progress}`)),
      section: jest.fn((section) => order.push(`section:${section}`)),
      complete: jest.fn(() => order.push('complete')),
      error: jest.fn(),
    };

    await service.process(record, userId, new AbortController().signal, events, 'request-id');

    expect(repository.complete).toHaveBeenCalledTimes(1);
    expect(repository.complete).toHaveBeenCalledWith(
      record.id,
      userId,
      expect.anything(),
      expect.any(AbortSignal),
    );
    expect(order.at(-2)).toBe('persisted');
    expect(order.at(-1)).toBe('complete');
    expect(events.error).not.toHaveBeenCalled();
    expect(events.section.mock.calls.map(([section]) => section))
      .toEqual(['performance', 'topics', 'difficulty', 'consistency', 'recommendations']);
  });

  it('marks a disconnected analysis cancelled without persisting or completing it', async () => {
    const controller = new AbortController();
    const repository: AnalysisRepository = {
      createAndStart: jest.fn(),
      markCancelled: jest.fn().mockResolvedValue(undefined),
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
    };
    const codeforces: CodeforcesClient = {
      getUserInfo: jest.fn((_handle, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        controller.abort(new Error('client disconnected'));
      })),
      getUserRating: jest.fn().mockResolvedValue([]),
      getUserStatus: jest.fn().mockResolvedValue([]),
    };
    const interpreter: AnalysisInterpreter = {
      generateSection: jest.fn(),
    };
    const service = new AnalysisService(repository, new AnalysisPipeline(
      codeforces,
      new DeterministicAnalysisEngine(),
      new AnalysisSectionRunner(interpreter),
    ), mailDeliveryStub());
    const events = {
      progress: jest.fn(),
      section: jest.fn(),
      complete: jest.fn(),
      error: jest.fn(),
    };

    await service.process(record, userId, controller.signal, events, 'request-id');

    expect(repository.markCancelled).toHaveBeenCalledWith(record.id, userId);
    expect(repository.complete).not.toHaveBeenCalled();
    expect(events.complete).not.toHaveBeenCalled();
  });

  it('marks a disconnected analysis cancelled when signal aborts during persistence', async () => {
    const controller = new AbortController();
    const repository: AnalysisRepository = {
      createAndStart: jest.fn(),
      markCancelled: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn(),
      complete: jest.fn(async () => {
        controller.abort(new Error('client disconnected'));
        throw controller.signal.reason;
      }),
      listOwned: jest.fn(),
      findOwned: jest.fn(),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const codeforces: CodeforcesClient = {
      getUserInfo: jest.fn().mockResolvedValue(profile),
      getUserRating: jest.fn().mockResolvedValue([]),
      getUserStatus: jest.fn().mockResolvedValue([]),
    };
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
    const service = new AnalysisService(repository, new AnalysisPipeline(
      codeforces,
      new DeterministicAnalysisEngine(),
      new AnalysisSectionRunner(interpreter),
    ), mailDeliveryStub());
    const events = {
      progress: jest.fn(),
      section: jest.fn(),
      complete: jest.fn(),
      error: jest.fn(),
    };

    await service.process(record, userId, controller.signal, events, 'request-id');

    expect(repository.markCancelled).toHaveBeenCalledWith(record.id, userId);
    expect(repository.markFailed).not.toHaveBeenCalled();
    expect(events.complete).not.toHaveBeenCalled();
    expect(events.error).toHaveBeenCalledWith({
      code: 'ANALYSIS_CANCELLED',
      message: 'Analysis was cancelled.',
      retryable: false,
      stage: 'analysis_failed',
    });
  });


  it('maps unverified and state-conflict create/retry outcomes', async () => {
    const repo: AnalysisRepository = {
      createAndStart: jest.fn()
        .mockResolvedValueOnce({ outcome: 'unverified' })
        .mockResolvedValueOnce({ outcome: 'state_conflict' }),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn(),
      listOwned: jest.fn(),
      findOwned: jest.fn().mockResolvedValue({ ...record, status: 'failed' }),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn().mockResolvedValue({ outcome: 'unverified' }),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const service = new AnalysisService(repo, { run: jest.fn() }, mailDeliveryStub());

    await expect(service.create(userId, 'tourist'))
      .rejects.toMatchObject({ status: 403, code: 'EMAIL_VERIFICATION_REQUIRED' });
    await expect(service.create(userId, 'tourist'))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_STATE_CONFLICT' });
    await expect(service.retry(userId, record.id))
      .rejects.toMatchObject({ status: 403, code: 'EMAIL_VERIFICATION_REQUIRED' });
  });

  it('treats lost completion persistence as cancellation without complete notification', async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn(),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn().mockResolvedValue(null),
      listOwned: jest.fn(),
      findOwned: jest.fn().mockResolvedValue(record),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const mailer = mailDeliveryStub();
    const service = new AnalysisService(repository, { run: jest.fn().mockResolvedValue({}) }, mailer);
    const events = { progress: jest.fn(), section: jest.fn(), complete: jest.fn(), error: jest.fn() };

    await service.process(record, userId, new AbortController().signal, events, 'request-id');

    expect(events.complete).not.toHaveBeenCalled();
    expect(events.error).toHaveBeenCalledWith({
      code: 'ANALYSIS_CANCELLED',
      message: 'Analysis was cancelled.',
      retryable: false,
      stage: 'analysis_failed',
    });
    expect(mailer.sendAnalysisCompleted).not.toHaveBeenCalled();
  });

  it('treats a lost failure transition as cancellation instead of a failure error', async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn(),
      markCancelled: jest.fn(),
      markFailed: jest.fn().mockResolvedValue(false),
      complete: jest.fn(),
      listOwned: jest.fn(),
      findOwned: jest.fn().mockResolvedValue(record),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const service = new AnalysisService(
      repository,
      { run: jest.fn().mockRejectedValue(new Error('pipeline boom')) },
      mailDeliveryStub(),
    );
    const events = { progress: jest.fn(), section: jest.fn(), complete: jest.fn(), error: jest.fn() };

    await service.process(record, userId, new AbortController().signal, events, 'request-id');

    expect(repository.markFailed).toHaveBeenCalledWith(record.id, userId, 'ANALYSIS_FAILED');
    expect(events.error).toHaveBeenCalledWith({
      code: 'ANALYSIS_CANCELLED',
      message: 'Analysis was cancelled.',
      retryable: false,
      stage: 'analysis_failed',
    });
    expect(events.complete).not.toHaveBeenCalled();
  });

  it('stops before pipeline work when cancelled before controller registration', async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn(),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn(),
      listOwned: jest.fn(),
      findOwned: jest.fn()
        .mockResolvedValueOnce({ ...record, status: 'processing' })
        .mockResolvedValueOnce({ ...record, status: 'cancelled' }),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn().mockResolvedValue('cancelled'),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const pipeline = { run: jest.fn() };
    const service = new AnalysisService(repository, pipeline, mailDeliveryStub());
    const events = { progress: jest.fn(), section: jest.fn(), complete: jest.fn(), error: jest.fn() };

    await service.cancel(userId, record.id);
    await service.process(record, userId, new AbortController().signal, events, 'request-id');

    expect(pipeline.run).not.toHaveBeenCalled();
    expect(events.complete).not.toHaveBeenCalled();
    expect(events.error).toHaveBeenCalledWith(expect.objectContaining({ code: 'ANALYSIS_CANCELLED' }));
  });
});
