import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { createCsrfProtection, createCsrfTokenHandler } from '../../middlewares/csrf.middleware';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { requestIdMiddleware } from '../../middlewares/request-id.middleware';
import { AnalysisHistoryService } from '../../modules/analysis/analysis-history.service';
import { AnalysisService } from '../../modules/analysis/analysis.service';
import type { AnalysisRecord, AnalysisRepository } from '../../modules/analysis/analysis.types';
import { createAnalysisRouter } from '../../modules/analysis/analysis.routes';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import { analysisReportV1Schema } from '../../modules/analysis/engine/schemas/analysis-report.schema';
import type { AnalysisReportV1 } from '../../modules/analysis/engine/schemas/analysis-report.schema';
import { mailDeliveryStub } from '../helpers/fakes';

const FRONTEND_ORIGIN = 'http://localhost:5173';
const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const baseId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const targetId = 'b1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const thirdId = 'c1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

function makeReport(analysisId: string): AnalysisReportV1 {
  const deterministic = new DeterministicAnalysisEngine().analyze({
    profile: {
      handle: 'tourist',
      rank: null,
      maxRank: null,
      rating: null,
      maxRating: null,
      contribution: null,
      friendOfCount: null,
      registrationTimeSeconds: null,
    },
    submissions: [],
    ratingChanges: [],
  });
  return analysisReportV1Schema.parse({
    schemaVersion: '1.0.0',
    ...deterministic,
    metadata: {
      analysisId,
      generatedAt: '2026-01-03T10:15:00.000Z',
      analysisWindow: { startAt: null, endAt: null },
      source: {
        provider: 'codeforces',
        handle: 'tourist',
        submissionsFetched: 0,
        ratingChangesFetched: 0,
      },
      metricVersion: '1.0.0',
      ai: { provider: 'google-genai', model: 'gemini-test', promptVersion: '1.1.0' },
    },
    interpretations: {
      performance: { summary: 'Insufficient data.', observations: [] },
      topics: { summary: 'Insufficient data.', insights: [] },
      difficulty: { summary: 'Insufficient data.', insights: [] },
      consistency: { summary: 'Insufficient data.', observations: [] },
      recommendations: { items: [] },
    },
  });
}

const record: AnalysisRecord = {
  id: baseId,
  userId,
  codeforcesUsername: 'tourist',
  selection: { contestIds: [10] },
  status: 'completed',
  fullContent: makeReport(baseId),
  errorCode: null,
  startedAt: '2026-01-03T10:15:00.000Z',
  completedAt: '2026-01-03T10:16:00.000Z',
  createdAt: '2026-01-03T10:15:00.000Z',
};

function makeTargetRecord(): AnalysisRecord {
  return {
    ...record,
    id: targetId,
    selection: { dateRange: { from: '2024-01-01', to: '2024-01-02' } },
    fullContent: makeReport(targetId),
  };
}

describe('analysis intelligence routes', () => {
  let app: express.Express;
  let repository: jest.Mocked<AnalysisRepository>;
  let pipeline: { run: jest.Mock };

  beforeAll(() => {
    repository = {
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
    };
    pipeline = { run: jest.fn() };
    const service = new AnalysisService(repository, pipeline, mailDeliveryStub());
    const history = new AnalysisHistoryService(repository);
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
    app.get('/authenticate-test-session', (request_, response) => {
      request_.session.userId = userId;
      request_.session.authenticatedAt = Date.now();
      response.status(204).end();
    });
    app.use(createCsrfProtection(FRONTEND_ORIGIN));
    app.use('/api/v1/analyses', createAnalysisRouter(service, history));
    app.use(errorMiddleware);
  });

  beforeEach(() => {
    repository.listOwned.mockResolvedValue({ entries: [record], hasMore: false });
    repository.findOwned.mockResolvedValue(null);
    repository.bulkDeleteOwned.mockResolvedValue('deleted');
    repository.complete.mockResolvedValue('2026-01-03T10:16:00.000Z');
  });

  it('filters history by status and case-insensitive handle while preserving selection', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    const response = await client.get('/api/v1/analyses?limit=10&status=completed&handle=%20ToUrIsT%20');

    expect(response.status).toBe(200);
    expect(repository.listOwned).toHaveBeenCalledWith(userId, 10, undefined, {
      status: 'completed',
      handle: 'ToUrIsT',
    });
    expect(response.body).toMatchObject({
      data: {
        analyses: [{
          id: baseId,
          selection: { contestIds: [10] },
          status: 'completed',
        }],
      },
    });

    expect((await client.get('/api/v1/analyses?status=bad')).status).toBe(422);
    expect((await client.get('/api/v1/analyses?handle=x')).status).toBe(422);
  });

  it('compares completed analyses through a static route before the analysis ID route', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const target = makeTargetRecord();
    repository.findOwned.mockImplementation(async (id) => (
      id === baseId ? record : id === targetId ? target : null
    ));

    const response = await client.get(
      `/api/v1/analyses/compare?baseId=${baseId}&targetId=${targetId}`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      data: {
        base: {
          analysisId: baseId,
          codeforcesUsername: 'tourist',
          selection: { contestIds: [10] },
          schemaVersion: '1.0.0',
          metricVersion: '1.0.0',
        },
        target: {
          analysisId: targetId,
          selection: { dateRange: { from: '2024-01-01', to: '2024-01-02' } },
          schemaVersion: '1.0.0',
          metricVersion: '1.0.0',
        },
        scalar: {
          activityMetrics: {
            submissionCount: { base: 0, target: 0, delta: 0, direction: 'same' },
          },
        },
      },
    });

    const sameIds = await client.get(
      `/api/v1/analyses/compare?baseId=${baseId}&targetId=${baseId}`,
    );
    expect(sameIds.status).toBe(422);
    expect(sameIds.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const badQuery = await client.get(
      `/api/v1/analyses/compare?baseId=bad&targetId=${targetId}`,
    );
    expect(badQuery.status).toBe(422);

    const missing = await client.get(
      `/api/v1/analyses/compare?baseId=${baseId}&targetId=${thirdId}`,
    );
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ error: { code: 'NOT_FOUND' } });

    expect((await request(app).get(
      `/api/v1/analyses/compare?baseId=${baseId}&targetId=${targetId}`,
    )).status).toBe(401);
  });

  it('bulk deletes owned analyses with CSRF and returns deleted IDs in input order', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const csrf = await client.get('/csrf').set('Origin', FRONTEND_ORIGIN);
    const token = csrf.body.data.csrfToken as string;

    const response = await client
      .post('/api/v1/analyses/bulk-delete')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', token)
      .send({ analysisIds: [thirdId, baseId] });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: { deletedIds: [thirdId, baseId] } });
    expect(repository.bulkDeleteOwned).toHaveBeenCalledWith(userId, [thirdId, baseId]);

    const duplicate = await client
      .post('/api/v1/analyses/bulk-delete')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', token)
      .send({ analysisIds: [baseId, baseId] });
    expect(duplicate.status).toBe(422);
    expect(duplicate.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const empty = await client
      .post('/api/v1/analyses/bulk-delete')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', token)
      .send({ analysisIds: [] });
    expect(empty.status).toBe(422);

    const missingCsrf = await client
      .post('/api/v1/analyses/bulk-delete')
      .set('Origin', FRONTEND_ORIGIN)
      .send({ analysisIds: [baseId] });
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body).toMatchObject({ error: { code: 'CSRF_INVALID' } });

    repository.bulkDeleteOwned.mockResolvedValueOnce('not_found');
    const notFound = await client
      .post('/api/v1/analyses/bulk-delete')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', token)
      .send({ analysisIds: [baseId] });
    expect(notFound.status).toBe(404);

    repository.bulkDeleteOwned.mockResolvedValueOnce('processing');
    const processing = await client
      .post('/api/v1/analyses/bulk-delete')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', token)
      .send({ analysisIds: [baseId] });
    expect(processing.status).toBe(409);
    expect(processing.body).toMatchObject({ error: { code: 'ANALYSIS_IN_PROGRESS' } });
  });

  it('passes normalized selection from create requests to the repository', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const csrf = await client.get('/csrf').set('Origin', FRONTEND_ORIGIN);
    const token = csrf.body.data.csrfToken as string;
    repository.createAndStart.mockResolvedValue({
      outcome: 'created',
      record: {
        ...record,
        id: thirdId,
        selection: { contestIds: [10, 20] },
        status: 'processing',
        fullContent: null,
        completedAt: null,
      },
      created: true,
    });
    pipeline.run.mockResolvedValue(makeReport(thirdId));

    const response = await client
      .post('/api/v1/analyses')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', token)
      .set('Accept', 'text/event-stream')
      .send({ codeforcesUsername: 'tourist', selection: { contestIds: [20, 10] } });

    expect(response.status).toBe(200);
    expect(repository.createAndStart).toHaveBeenCalledWith(
      userId,
      'tourist',
      undefined,
      { contestIds: [10, 20] },
    );
    expect(response.text).toContain('event: complete');
  });
});
