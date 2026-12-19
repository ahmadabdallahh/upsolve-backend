import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { AnalysisHistoryService } from '../../modules/analysis/analysis-history.service';
import { AnalysisService } from '../../modules/analysis/analysis.service';
import type { AnalysisRecord, AnalysisRepository } from '../../modules/analysis/analysis.types';
import { createAnalysisRouter } from '../../modules/analysis/analysis.routes';
import { mailDeliveryStub } from '../helpers/fakes';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const record: AnalysisRecord = {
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

describe('analysis history routes', () => {
  let app: express.Express;
  let repository: jest.Mocked<AnalysisRepository>;

  beforeAll(async () => {
    repository = {
      createAndStart: jest.fn().mockResolvedValue({ outcome: 'created', record, created: true }),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn(),
      listOwned: jest.fn().mockResolvedValue({ entries: [record], hasMore: false }),
      findOwned: jest.fn().mockResolvedValue(record),
      deleteOwned: jest.fn().mockResolvedValue('processing'),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const analysis = new AnalysisService(repository, { run: jest.fn() }, mailDeliveryStub());
    app = express();
    app.use(session({
      name: 'cfai.sid',
      secret: 'integration-session-secret-long-enough-123456',
      resave: false,
      saveUninitialized: false,
    }));
    app.get('/authenticate-test-session', (request, response) => {
      request.session.userId = userId;
      request.session.authenticatedAt = Date.now();
      response.status(204).end();
    });
    app.use('/analyses', createAnalysisRouter(analysis, new AnalysisHistoryService(repository)));
    app.use(errorMiddleware);
  });

  it('scopes history, retrieval, visualizations, and deletion to the session identity', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const list = await client.get('/analyses?limit=1');
    expect(list.body).toMatchObject({
      data: {
        analyses: [{ id: analysisId, codeforcesUsername: 'tourist' }],
        nextCursor: null,
      },
    });
    expect(repository.listOwned).toHaveBeenCalledWith(userId, 1, undefined);

    const missing = await client.get(`/analyses/${analysisId}`);
    expect(missing.body).toMatchObject({
      data: { analysis: { id: analysisId, status: 'processing', fullContent: null } },
    });
    expect(repository.findOwned).toHaveBeenCalledWith(analysisId, userId);

    const visualization = await client.get(`/analyses/${analysisId}/visualizations`);
    expect(visualization.status).toBe(409);
    const deletion = await client.delete(`/analyses/${analysisId}`);
    expect(deletion.status).toBe(409);

    repository.findOwned.mockResolvedValueOnce(null);
    expect((await client.get(`/analyses/${analysisId}`)).status).toBe(404);
    expect((await request(app).get(`/analyses/${analysisId}`)).status).toBe(401);
  });
});
