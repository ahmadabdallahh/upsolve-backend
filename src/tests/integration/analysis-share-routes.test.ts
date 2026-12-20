import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { AnalysisShareService } from '../../modules/analysis/analysis-share.service';
import { createAnalysisRouter } from '../../modules/analysis/analysis.routes';
import { AnalysisService } from '../../modules/analysis/analysis.service';
import type { AnalysisRecord, AnalysisShareRepository } from '../../modules/analysis/analysis.types';
import { mailDeliveryStub } from '../helpers/fakes';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const createdAt = '2026-01-03T10:16:00.000Z';
const expiresAt = '2026-04-03T10:16:00.000Z';

function makeRecord(overrides: Partial<AnalysisRecord> = {}): AnalysisRecord {
  return {
    id: analysisId,
    userId,
    codeforcesUsername: 'tourist',
    selection: null,
    status: 'completed',
    fullContent: null,
    errorCode: null,
    startedAt: '2026-01-03T10:15:00.000Z',
    completedAt: createdAt,
    createdAt,
    ...overrides,
  };
}

function createShareApp(options: {
  owned?: AnalysisRecord | null;
  share?: { analysisId: string; token: string; createdAt: string; expiresAt: string } | null;
} = {}) {
  const owned = options.owned === undefined ? makeRecord() : options.owned;
  const shares: jest.Mocked<AnalysisShareRepository> = {
    createOrGet: jest.fn().mockResolvedValue({
      analysisId,
      token: 'token-1',
      createdAt,
      expiresAt,
    }),
    findByAnalysisId: jest.fn().mockResolvedValue(options.share ?? null),
    revoke: jest.fn().mockResolvedValue(undefined),
    findByToken: jest.fn().mockResolvedValue(null),
  };
  const analyses = {
    findOwned: jest.fn().mockResolvedValue(owned),
  };
  const analysisService = new AnalysisService(
    {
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
    },
    { run: jest.fn() },
    mailDeliveryStub(),
  );
  const app = express();
  app.use(express.json());
  app.use(session({
    name: 'cfai.sid',
    secret: 'integration-session-secret-long-enough-123456',
    resave: false,
    saveUninitialized: false,
  }));
  app.get('/authenticate-test-session', (req, res) => {
    req.session.userId = userId;
    req.session.authenticatedAt = Date.now();
    res.status(204).end();
  });
  app.use(
    '/analyses',
    createAnalysisRouter(
      analysisService,
      undefined,
      new AnalysisShareService(analyses, shares),
    ),
  );
  app.use(errorMiddleware);
  return { app, shares, analyses };
}

describe('analysis share routes', () => {
  it('returns { share: null } when not shared and includes ownership checks', async () => {
    const { app, shares, analyses } = createShareApp();
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    const response = await client.get(`/analyses/${analysisId}/share`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: { share: null } });
    expect(analyses.findOwned).toHaveBeenCalledWith(analysisId, userId);
    expect(shares.findByAnalysisId).toHaveBeenCalledWith(analysisId);

    const anonymous = await request(app).get(`/analyses/${analysisId}/share`);
    expect(anonymous.status).toBe(401);

    analyses.findOwned.mockResolvedValueOnce(null);
    const missing = await client.get(`/analyses/${analysisId}/share`);
    expect(missing.status).toBe(404);
  });

  it('returns the existing share with createdAt and POST includes createdAt', async () => {
    const { app, shares } = createShareApp({
      share: { analysisId, token: 'token-1', createdAt, expiresAt },
    });
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    const response = await client.get(`/analyses/${analysisId}/share`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      data: {
        share: {
          analysisId,
          token: 'token-1',
          path: '/api/v1/shared/token-1',
          createdAt,
          expiresAt,
        },
      },
    });

    const created = await client.post(`/analyses/${analysisId}/share`);
    expect(created.status).toBe(200);
    expect(created.body).toEqual({
      data: {
        share: {
          analysisId,
          token: 'token-1',
          path: '/api/v1/shared/token-1',
          createdAt,
          expiresAt,
        },
      },
    });
    expect(shares.createOrGet).toHaveBeenCalledWith(analysisId, expect.any(String));
  });

  it('requires a completed analysis consistent with create rules', async () => {
    const { app } = createShareApp({ owned: makeRecord({ status: 'processing' }) });
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    const response = await client.get(`/analyses/${analysisId}/share`);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: { code: 'ANALYSIS_NOT_COMPLETED' } });
  });
});
