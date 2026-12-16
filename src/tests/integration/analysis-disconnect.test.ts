import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { AnalysisPipeline } from '../../modules/analysis/analysis.pipeline';
import { AnalysisService } from '../../modules/analysis/analysis.service';
import type { AnalysisRepository, AnalysisRecord } from '../../modules/analysis/analysis.types';
import { AnalysisController } from '../../modules/analysis/analysis.controller';
import { AnalysisSectionRunner } from '../../modules/analysis/analysis.section-runner';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import type { AnalysisInterpreter } from '../../modules/ai/ai.types';
import type { CodeforcesClient } from '../../modules/codeforces/codeforces.client';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const record: AnalysisRecord = {
  id: 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
  userId,
  codeforcesUsername: 'tourist',
  status: 'processing',
  fullContent: null,
  errorCode: null,
  startedAt: '2026-01-03T10:15:00.000Z',
  completedAt: null,
  createdAt: '2026-01-03T10:15:00.000Z',
};

class TestResponse extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  readonly chunks: string[] = [];

  status(): this {
    return this;
  }

  set(): this {
    return this;
  }

  flushHeaders(): void {}

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }

  end(): void {
    this.writableEnded = true;
  }
}

describe('analysis SSE disconnect', () => {
  it('aborts upstream processing and marks the record cancelled on stream closure', async () => {
    let resolveProcessingStarted!: () => void;
    const processingStarted = new Promise<void>((resolve) => { resolveProcessingStarted = resolve; });
    let resolveCancellationPersisted!: () => void;
    const cancellationPersisted = new Promise<void>((resolve) => { resolveCancellationPersisted = resolve; });
    const markCancelled = jest.fn().mockImplementation(async () => resolveCancellationPersisted());
    const repository: AnalysisRepository = {
      createAndStart: jest.fn().mockResolvedValue({ record, created: true }),
      markCancelled,
      markFailed: jest.fn(),
      complete: jest.fn(),
      listOwned: jest.fn(),
      findOwned: jest.fn(),
      deleteOwned: jest.fn(),
    };
    const codeforces: CodeforcesClient = {
      getUserInfo: jest.fn((_handle, signal) => new Promise((_resolve, reject) => {
        resolveProcessingStarted();
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })),
      getUserRating: jest.fn().mockResolvedValue([]),
      getUserStatus: jest.fn().mockResolvedValue([]),
    };
    const interpreter: AnalysisInterpreter = { generateSection: jest.fn() };
    const service = new AnalysisService(repository, new AnalysisPipeline(
      codeforces,
      new DeterministicAnalysisEngine(),
      new AnalysisSectionRunner(interpreter),
    ));
    const controller = new AnalysisController(service);
    const request = {
      auth: { userId },
      body: { codeforcesUsername: 'tourist' },
      requestId: 'test-request-id',
      get: jest.fn().mockReturnValue(undefined),
    } as unknown as Request;
    const response = new TestResponse();
    const completion = controller.create(request, response as unknown as Response, jest.fn());

    await processingStarted;
    response.destroyed = true;
    response.emit('close');
    await cancellationPersisted;
    await completion;

    expect(markCancelled).toHaveBeenCalledWith(record.id, userId);
    expect(response.chunks.join('')).toContain('event: meta');
    expect(response.chunks.join('')).not.toContain('event: complete');
  });
});
