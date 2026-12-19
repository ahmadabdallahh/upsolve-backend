import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { createCsrfProtection, createCsrfTokenHandler } from '../../middlewares/csrf.middleware';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { requestIdMiddleware } from '../../middlewares/request-id.middleware';
import { AnalysisService } from '../../modules/analysis/analysis.service';
import { AnalysisPipeline } from '../../modules/analysis/analysis.pipeline';
import { AnalysisSectionRunner } from '../../modules/analysis/analysis.section-runner';
import { createAnalysisRouter } from '../../modules/analysis/analysis.routes';
import type { AnalysisRepository, AnalysisRecord } from '../../modules/analysis/analysis.types';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import type { AnalysisInterpreter } from '../../modules/ai/ai.types';
import type { CodeforcesClient } from '../../modules/codeforces/codeforces.client';
import { mailDeliveryStub } from '../helpers/fakes';

const FRONTEND_ORIGIN = 'http://localhost:5173';
const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const record: AnalysisRecord = {
  id: 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
  userId,
  codeforcesUsername: 'tourist',
  selection: { contestIds: [99] },
  status: 'processing',
  fullContent: null,
  errorCode: null,
  startedAt: '2026-01-03T10:15:00.000Z',
  completedAt: null,
  createdAt: '2026-01-03T10:15:00.000Z',
};

describe('analysis selection empty contract', () => {
  it('streams an ANALYSIS_SELECTION_EMPTY error event and persists a failed row', async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record, created: true }),
      markCancelled: jest.fn(),
      markFailed: jest.fn().mockResolvedValue(true),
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
      getUserStatus: jest.fn().mockResolvedValue([{
        id: 1,
        creationTimeSeconds: 1_700_000_000,
        contestId: 10,
        problemIndex: 'A',
        problemIdentity: '10:A',
        rating: 800,
        tags: ['math'],
        verdict: 'accepted',
        language: 'GNU C++20',
        participantType: 'CONTESTANT',
      }]),
    };
    const interpreter: AnalysisInterpreter = { generateSection: jest.fn() };
    const service = new AnalysisService(repository, new AnalysisPipeline(
      codeforces,
      new DeterministicAnalysisEngine(),
      new AnalysisSectionRunner(interpreter),
      () => new Date('2026-01-03T10:16:00.000Z'),
    ), mailDeliveryStub());
    const app = express();
    app.use(requestIdMiddleware);
    app.use(express.json());
    app.use(session({
      name: 'cfai.sid',
      secret: 'integration-session-secret-long-enough-123456',
      resave: false,
      saveUninitialized: false,
    }));
    app.get('/csrf', createCsrfTokenHandler(FRONTEND_ORIGIN));
    app.get('/authenticate-test-session', (request_, response) => {
      request_.session.userId = userId;
      request_.session.authenticatedAt = Date.now();
      response.status(204).end();
    });
    app.use(createCsrfProtection(FRONTEND_ORIGIN));
    app.use('/analyses', createAnalysisRouter(service));
    app.use(errorMiddleware);

    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const csrfResponse = await client.get('/csrf').set('Origin', FRONTEND_ORIGIN);
    const response = await client
      .post('/analyses')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfResponse.body.data.csrfToken as string)
      .set('Accept', 'text/event-stream')
      .send({ codeforcesUsername: 'tourist', selection: { contestIds: [99] } });
    const body = response.text;
    const events = [...body.matchAll(/^event: (\w+)$/gm)].map((match) => match[1]);

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(events[0]).toBe('meta');
    expect(events.at(-1)).toBe('error');
    expect(body).toContain('"code":"ANALYSIS_SELECTION_EMPTY"');
    expect(body).toContain('"retryable":false');
    expect(body).not.toContain('event: complete');
    expect(repository.markFailed).toHaveBeenCalledWith(record.id, userId, 'ANALYSIS_SELECTION_EMPTY');
    expect(repository.complete).not.toHaveBeenCalled();
    expect(interpreter.generateSection).not.toHaveBeenCalled();
  });
});
