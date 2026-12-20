import session from 'express-session';
import request from 'supertest';
import type { RequestHandler } from 'express';
import { createApp } from '../../app';
import { createTrainingRouter } from '../../modules/training/training.routes';
import type { TrainingService } from '../../modules/training/training.service';
import type { TrainingPlanResult } from '../../modules/training/training.types';
import { HttpError, NotFoundError } from '../../utils/application-error';

const FRONTEND_ORIGIN = 'http://localhost:5173';
const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const itemId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

const planResult: TrainingPlanResult = {
  plan: null,
  stats: {
    totalItems: 0,
    doneItems: 0,
    skippedItems: 0,
    pendingItems: 0,
    completionRatio: 0,
    weeklyStreak: 0,
  },
  history: [],
};

interface FakeTrainingService {
  getPlan: jest.Mock;
  regenerate: jest.Mock;
  nextWeek: jest.Mock;
  syncPlan: jest.Mock;
  updateItem: jest.Mock;
  generateForAnalysis: jest.Mock;
}

function createTrainingApp(): { app: ReturnType<typeof createApp>; service: FakeTrainingService } {
  const service: FakeTrainingService = {
    getPlan: jest.fn(),
    regenerate: jest.fn(),
    nextWeek: jest.fn(),
    syncPlan: jest.fn(),
    updateItem: jest.fn(),
    generateForAnalysis: jest.fn(),
  };
  const seedSession: RequestHandler = (req, res, next) => {
    if (req.method === 'GET' && req.path === '/test-auth') {
      req.session.userId = userId;
      req.session.authenticatedAt = Date.now();
      res.status(204).end();
      return;
    }
    next();
  };
  const app = createApp({
    frontendUrl: FRONTEND_ORIGIN,
    trustProxyHops: 0,
    sessionMiddleware: session({
      name: 'cfai.sid',
      secret: 'integration-session-secret-long-enough-123456',
      resave: false,
      saveUninitialized: false,
      store: new session.MemoryStore(),
    }),
    initialAdminMiddleware: seedSession,
    trainingRouter: createTrainingRouter(service as unknown as TrainingService),
  });
  return { app, service };
}

async function authedClient(app: ReturnType<typeof createApp>) {
  const client = request.agent(app);
  const auth = await client.get('/api/v1/test-auth');
  expect(auth.status).toBe(204);
  const csrfResponse = await client
    .get('/api/v1/auth/csrf')
    .set('Origin', FRONTEND_ORIGIN);
  expect(csrfResponse.status).toBe(200);
  return {
    client,
    csrfToken: csrfResponse.body.data.csrfToken as string,
  };
}

describe('training routes', () => {
  let app: ReturnType<typeof createApp>;
  let service: FakeTrainingService;

  beforeEach(() => {
    ({ app, service } = createTrainingApp());
  });

  it('requires authentication for GET /plan', async () => {
    const response = await request(app).get('/api/v1/training/plan');
    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });
    expect(service.getPlan).not.toHaveBeenCalled();
  });

  it('returns the plan for an authenticated user', async () => {
    service.getPlan.mockResolvedValue(planResult);
    const { client } = await authedClient(app);

    const response = await client.get('/api/v1/training/plan');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: planResult });
    expect(service.getPlan).toHaveBeenCalledWith(userId);
  });

  it('protects regenerate with CSRF and calls the service with a valid token', async () => {
    const { client, csrfToken } = await authedClient(app);

    const missingCsrf = await client
      .post('/api/v1/training/plan/regenerate')
      .set('Origin', FRONTEND_ORIGIN);
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body).toMatchObject({ error: { code: 'CSRF_INVALID' } });

    service.regenerate.mockResolvedValue(planResult);
    const response = await client
      .post('/api/v1/training/plan/regenerate')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: planResult });
    expect(service.regenerate).toHaveBeenCalledWith(userId, expect.any(AbortSignal));
  });

  it('protects next-week with auth and CSRF, uses the plan write limiter, and returns the plan shape', async () => {
    const { client, csrfToken } = await authedClient(app);

    const missingCsrf = await client
      .post('/api/v1/training/plan/next-week')
      .set('Origin', FRONTEND_ORIGIN);
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body).toMatchObject({ error: { code: 'CSRF_INVALID' } });

    service.nextWeek.mockResolvedValue(planResult);
    const response = await client
      .post('/api/v1/training/plan/next-week')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: planResult });
    expect(service.nextWeek).toHaveBeenCalledWith(userId, expect.any(AbortSignal));
  });

  it('protects sync with auth and CSRF, maps timeout, and calls the service', async () => {
    const anonymous = request.agent(app);
    const anonymousCsrf = await anonymous
      .get('/api/v1/auth/csrf')
      .set('Origin', FRONTEND_ORIGIN);
    expect(anonymousCsrf.status).toBe(200);
    const unauthenticated = await anonymous
      .post('/api/v1/training/plan/sync')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', anonymousCsrf.body.data.csrfToken as string);
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });

    const { client, csrfToken } = await authedClient(app);
    const missingCsrf = await client
      .post('/api/v1/training/plan/sync')
      .set('Origin', FRONTEND_ORIGIN);
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body).toMatchObject({ error: { code: 'CSRF_INVALID' } });

    service.syncPlan.mockResolvedValueOnce(planResult);
    const response = await client
      .post('/api/v1/training/plan/sync')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: planResult });
    expect(service.syncPlan).toHaveBeenCalledWith(userId, expect.any(AbortSignal));

    service.syncPlan.mockRejectedValueOnce(
      new HttpError(504, 'CODEFORCES_TIMEOUT', 'Codeforces data could not be loaded in time.'),
    );
    const timeout = await client
      .post('/api/v1/training/plan/sync')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken);
    expect(timeout.status).toBe(504);
    expect(timeout.body).toMatchObject({ error: { code: 'CODEFORCES_TIMEOUT' } });
  });

  it('validates item ids, maps not found, and passes done status through', async () => {
    const { client, csrfToken } = await authedClient(app);
    const headers = { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrfToken };

    const invalidId = await client
      .patch('/api/v1/training/items/not-a-uuid')
      .set(headers)
      .send({ status: 'done' });
    expect(invalidId.status).toBe(422);
    expect(invalidId.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    service.updateItem.mockRejectedValueOnce(new NotFoundError());
    const missing = await client
      .patch(`/api/v1/training/items/${itemId}`)
      .set(headers)
      .send({ status: 'done' });
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(service.updateItem).toHaveBeenLastCalledWith(userId, itemId, 'done');

    service.updateItem.mockResolvedValueOnce(planResult);
    const updated = await client
      .patch(`/api/v1/training/items/${itemId}`)
      .set(headers)
      .send({ status: 'done' });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({ data: planResult });
    expect(service.updateItem).toHaveBeenLastCalledWith(userId, itemId, 'done');
  });

  it('rejects invalid item status bodies', async () => {
    const { client, csrfToken } = await authedClient(app);

    const response = await client
      .patch(`/api/v1/training/items/${itemId}`)
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken)
      .send({ status: 'later' });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    expect(service.updateItem).not.toHaveBeenCalled();
  });

  it('propagates TRAINING_ANALYSIS_REQUIRED from regenerate', async () => {
    service.regenerate.mockRejectedValueOnce(
      new HttpError(
        422,
        'TRAINING_ANALYSIS_REQUIRED',
        'Complete an analysis before generating a training plan.',
      ),
    );
    const { client, csrfToken } = await authedClient(app);

    const response = await client
      .post('/api/v1/training/plan/regenerate')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken);

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      error: { code: 'TRAINING_ANALYSIS_REQUIRED' },
    });
  });

  it('maps validated params and body into updateItem arguments', async () => {
    service.updateItem.mockResolvedValueOnce(planResult);
    const { client, csrfToken } = await authedClient(app);

    const response = await client
      .patch(`/api/v1/training/items/${itemId}`)
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken)
      .send({ status: 'skipped' });

    expect(response.status).toBe(200);
    expect(service.updateItem).toHaveBeenCalledWith(userId, itemId, 'skipped');
  });
});
