import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { createCsrfProtection, createCsrfTokenHandler } from '../../middlewares/csrf.middleware';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { requestIdMiddleware } from '../../middlewares/request-id.middleware';
import { AnalysisService } from '../../modules/analysis/analysis.service';
import { createAnalysisRouter } from '../../modules/analysis/analysis.routes';
import type { AnalysisRecord, AnalysisRepository } from '../../modules/analysis/analysis.types';
import type { AnalysisPipelinePort } from '../../modules/analysis/analysis.pipeline';
import { mailDeliveryStub } from '../helpers/fakes';

const FRONTEND_ORIGIN = 'http://localhost:5173';
const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const created: AnalysisRecord = {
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

function makeRepository(): AnalysisRepository {
  return {
    createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record: created, created: true }),
    markCancelled: jest.fn(),
    markFailed: jest.fn(),
    complete: jest.fn().mockResolvedValue('2026-01-03T10:16:00.000Z'),
    listOwned: jest.fn(),
    findOwned: jest.fn().mockResolvedValue({
      ...created,
      status: 'failed',
      errorCode: 'ANALYSIS_FAILED',
    }),
    deleteOwned: jest.fn(),
    bulkDeleteOwned: jest.fn(),
    createRetry: jest.fn().mockResolvedValue({
      outcome: 'created',
      record: { ...created, id: 'b1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c' },
      created: true,
    }),
    cancelActive: jest.fn(),
    findOwnerEmail: jest.fn(),
    findSavedHandle: jest.fn().mockResolvedValue('tourist'),
    recoverStale: jest.fn(),
  };
}

function makeApp(): express.Express {
  const pipeline: AnalysisPipelinePort = {
    run: jest.fn().mockResolvedValue({ schemaVersion: '1.0.0' }),
  };
  const repository = makeRepository();
  const service = new AnalysisService(repository, pipeline, mailDeliveryStub());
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
  app.get('/authenticate-test-session', (req, res) => {
    req.session.userId = userId;
    req.session.authenticatedAt = Date.now();
    res.status(204).end();
  });
  app.use(createCsrfProtection(FRONTEND_ORIGIN));
  app.use('/analyses', createAnalysisRouter(service));
  app.use(errorMiddleware);
  return app;
}

async function csrfClient(app: express.Express) {
  const client = request.agent(app);
  await client.get('/authenticate-test-session');
  const csrf = await client.get('/csrf').set('Origin', FRONTEND_ORIGIN);
  return { client, csrfToken: csrf.body.data.csrfToken as string };
}

describe('bodyless analysis requests', () => {
  it('accepts POST /analyses without a body using the saved handle', async () => {
    const app = makeApp();
    const { client, csrfToken } = await csrfClient(app);

    const response = await client
      .post('/analyses')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken)
      .set('Accept', 'text/event-stream');

    expect(response.status).toBe(200);
    expect(response.text).toContain('event: complete');
  });

  it('accepts POST /analyses/:id/retry without a body', async () => {
    const app = makeApp();
    const { client, csrfToken } = await csrfClient(app);

    const response = await client
      .post(`/analyses/${analysisId}/retry`)
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken)
      .set('Accept', 'text/event-stream');

    expect(response.status).toBe(200);
    expect(response.text).toContain('event: complete');
  });
});
