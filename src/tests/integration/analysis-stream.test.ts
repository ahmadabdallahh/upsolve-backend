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
import type { AnalysisRepository } from '../../modules/analysis/analysis.types';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import type { AnalysisInterpreter, AnalysisSections } from '../../modules/ai/ai.types';
import type { CodeforcesClient } from '../../modules/codeforces/codeforces.client';
import type { AnalysisRecord } from '../../modules/analysis/analysis.types';
import { mailDeliveryStub } from '../helpers/fakes';

const FRONTEND_ORIGIN = 'http://localhost:5173';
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

describe('analysis SSE endpoint', () => {
  let app: express.Express;

  beforeAll(async () => {
    const repository: AnalysisRepository = {
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record, created: true }),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn().mockResolvedValue('2026-01-03T10:16:00.000Z'),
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
      getUserStatus: jest.fn().mockResolvedValue([]),
    };
    const outputs: AnalysisSections = {
      performance: { summary: 'There is not enough performance data.', observations: [] },
      topics: { summary: 'There is not enough topic data.', insights: [] },
      difficulty: { summary: 'There is not enough difficulty data.', insights: [] },
      consistency: { summary: 'There is not enough consistency data.', observations: [] },
      recommendations: { items: [] },
    };
    const interpreter: AnalysisInterpreter = {
      async generateSection(section) {
        return {
          content: outputs[section],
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
    app = express();
    app.use(requestIdMiddleware);
    app.use(express.json());
    app.use(session({
      name: 'cfai.sid',
      secret: 'integration-session-secret-long-enough-123456',
      resave: false,
      saveUninitialized: false,
    }));
    app.get('/csrf', createCsrfTokenHandler(FRONTEND_ORIGIN));
    app.get('/authenticate-test-session', (request, response) => {
      request.session.userId = userId;
      request.session.authenticatedAt = Date.now();
      response.status(204).end();
    });
    app.use(createCsrfProtection(FRONTEND_ORIGIN));
    app.use('/analyses', createAnalysisRouter(service));
    app.use(errorMiddleware);
  });

  it('streams section outputs and completion only after repository persistence', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const csrfResponse = await client.get('/csrf').set('Origin', FRONTEND_ORIGIN);
    const response = await client
      .post('/analyses')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfResponse.body.data.csrfToken as string)
      .set('Accept', 'text/event-stream')
      .send({ codeforcesUsername: 'tourist' });
    const body = response.text;
    const events = [...body.matchAll(/^event: (\w+)$/gm)].map((match) => match[1]);

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['x-accel-buffering']).toBe('no');
    expect(events[0]).toBe('meta');
    expect(events.filter((event) => event === 'section')).toHaveLength(5);
    expect(events.at(-1)).toBe('complete');
    expect(body).toContain('"reportUrl":"/api/v1/analyses/a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c"');
  });
});
