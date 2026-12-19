import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { AnalysisPipeline } from '../../modules/analysis/analysis.pipeline';
import { AnalysisService } from '../../modules/analysis/analysis.service';
import type { AnalysisRepository, AnalysisRecord } from '../../modules/analysis/analysis.types';
import { AnalysisController } from '../../modules/analysis/analysis.controller';
import { AnalysisSectionRunner } from '../../modules/analysis/analysis.section-runner';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import type { AnalysisInterpreter, AnalysisSections } from '../../modules/ai/ai.types';
import type { CodeforcesClient } from '../../modules/codeforces/codeforces.client';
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

const outputs: AnalysisSections = {
  performance: { summary: 'There is not enough performance data.', observations: [] },
  topics: { summary: 'There is not enough topic data.', insights: [] },
  difficulty: { summary: 'There is not enough difficulty data.', insights: [] },
  consistency: { summary: 'There is not enough consistency data.', observations: [] },
  recommendations: { items: [] },
};

class TestResponse extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  flushError: Error | undefined;
  readonly chunks: string[] = [];

  status(): this {
    return this;
  }

  set(): this {
    return this;
  }

  flushHeaders(): void {
    if (this.flushError) throw this.flushError;
  }

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }

  end(): void {
    this.writableEnded = true;
  }
}

function makeClient(): CodeforcesClient {
  return {
    getUserInfo: jest.fn().mockResolvedValue({
      handle: 'tourist',
      rank: null,
      maxRank: null,
      rating: null,
      maxRating: null,
      contribution: null,
      friendOfCount: null,
      registrationTimeSeconds: null,
    }),
    getUserRating: jest.fn().mockResolvedValue([]),
    getUserStatus: jest.fn().mockResolvedValue([]),
  };
}

function makeInterpreter(): AnalysisInterpreter {
  return {
    async generateSection(section) {
      return {
        content: outputs[section],
        provider: 'google-genai',
        model: 'gemini-test',
        promptVersion: '1.1.0',
      };
    },
  };
}

function createRequest(): Request {
  return {
    auth: { userId },
    body: { codeforcesUsername: 'tourist' },
    requestId: 'test-request-id',
    get: jest.fn().mockReturnValue(undefined),
  } as unknown as Request;
}

describe('analysis durable jobs', () => {
  it('continues after the SSE stream closes and persists completion', async () => {
    let resolveProcessingStarted!: () => void;
    const processingStarted = new Promise<void>((resolve) => { resolveProcessingStarted = resolve; });
    let releaseCodeforces!: () => void;
    const gate = new Promise<void>((resolve) => { releaseCodeforces = resolve; });
    const complete = jest.fn().mockResolvedValue('2026-01-03T10:16:00.000Z');
    const repository: AnalysisRepository = {
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record, created: true }),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete,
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
    const codeforces = makeClient();
    codeforces.getUserInfo = jest.fn(async () => {
      resolveProcessingStarted();
      await gate;
      return {
        handle: 'tourist',
        rank: null,
        maxRank: null,
        rating: null,
        maxRating: null,
        contribution: null,
        friendOfCount: null,
        registrationTimeSeconds: null,
      };
    });
    const service = new AnalysisService(repository, new AnalysisPipeline(
      codeforces,
      new DeterministicAnalysisEngine(),
      new AnalysisSectionRunner(makeInterpreter()),
    ), mailDeliveryStub());
    const controller = new AnalysisController(service);
    const response = new TestResponse();
    const completion = controller.create(createRequest(), response as unknown as Response, jest.fn());

    await processingStarted;
    response.destroyed = true;
    response.emit('close');
    releaseCodeforces();
    await completion;

    expect(repository.markCancelled).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('aborts in-flight processing when explicitly cancelled', async () => {
    let resolveProcessingStarted!: () => void;
    const processingStarted = new Promise<void>((resolve) => { resolveProcessingStarted = resolve; });
    let resolveCancellationPersisted!: () => void;
    const cancellationPersisted = new Promise<void>((resolve) => { resolveCancellationPersisted = resolve; });
    const markCancelled = jest.fn().mockImplementation(async () => resolveCancellationPersisted());
    const repository: AnalysisRepository = {
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record, created: true }),
      markCancelled,
      markFailed: jest.fn(),
      complete: jest.fn(),
      listOwned: jest.fn(),
      findOwned: jest.fn().mockResolvedValue(record),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn().mockResolvedValue('cancelled'),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const codeforces: CodeforcesClient = {
      getUserInfo: jest.fn((_handle, signal) => new Promise((_resolve, reject) => {
        resolveProcessingStarted();
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })),
      getUserRating: jest.fn().mockResolvedValue([]),
      getUserStatus: jest.fn().mockResolvedValue([]),
    };
    const service = new AnalysisService(repository, new AnalysisPipeline(
      codeforces,
      new DeterministicAnalysisEngine(),
      new AnalysisSectionRunner({ generateSection: jest.fn() }),
    ), mailDeliveryStub());
    const controller = new AnalysisController(service);
    const response = new TestResponse();
    const completion = controller.create(createRequest(), response as unknown as Response, jest.fn());

    await processingStarted;
    await service.cancel(userId, record.id);
    await cancellationPersisted;
    await completion;

    expect(repository.cancelActive).toHaveBeenCalledWith(record.id, userId);
    expect(markCancelled).toHaveBeenCalledWith(record.id, userId);
    expect(response.chunks.join('')).not.toContain('event: complete');
    expect(response.chunks.join('')).toContain('ANALYSIS_CANCELLED');
  });

  it('unregisters controller and persists failed when SSE setup throws', async () => {
    const markFailed = jest.fn().mockResolvedValue(true);
    const repository: AnalysisRepository = {
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record, created: true }),
      markCancelled: jest.fn(),
      markFailed,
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
    const pipeline = { run: jest.fn() };
    const service = new AnalysisService(repository, pipeline, mailDeliveryStub());
    const registerSpy = jest.spyOn(service, 'registerController');
    const unregisterSpy = jest.spyOn(service, 'unregisterController');
    const controller = new AnalysisController(service);
    const response = new TestResponse();
    response.flushError = new Error('socket closed');

    await controller.create(createRequest(), response as unknown as Response, jest.fn());

    expect(registerSpy).toHaveBeenCalledWith(record.id, expect.any(AbortController));
    expect(unregisterSpy).toHaveBeenCalledWith(record.id, expect.any(AbortController));
    expect(markFailed).toHaveBeenCalledWith(record.id, userId, 'ANALYSIS_FAILED');
    expect(repository.markCancelled).not.toHaveBeenCalled();
    expect(pipeline.run).not.toHaveBeenCalled();
    expect(response.writableEnded).toBe(true);
  });
});
