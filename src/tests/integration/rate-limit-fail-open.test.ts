import express from 'express';
import request from 'supertest';

jest.mock('../../config/redis', () => ({
  getSharedRedis: jest.fn(async () => {
    throw new Error('redis down');
  }),
  markSharedRedisFailure: jest.fn(),
  REDIS_COMMAND_TIMEOUT_MS: 500,
}));

import { createEndpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';

describe('rate limit Redis outage behavior', () => {
  const originalRedisUrl = process.env.REDIS_URL;

  beforeEach(() => {
    process.env.REDIS_URL = 'redis://unreachable.example:6379';
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
  });

  it('fails closed for auth-sensitive buckets when Redis is configured but unavailable', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    const limiters = createEndpointRateLimiters();
    app.post('/login', ...limiters.login, (_req, res) => res.status(200).end());
    app.post('/signup', ...limiters.signup, (_req, res) => res.status(200).end());

    for (const path of ['/login', '/signup']) {
      const response = await request(app).post(path)
        .set('X-Forwarded-For', '198.51.100.1')
        .send({ identifier: 'coder@example.com', email: 'coder@example.com', password: 'ok' });
      expect(response.status).toBe(429);
      expect(response.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    }
  });

  it('still falls back to in-memory buckets for non-auth endpoints during Redis outages', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use((request, _response, next) => {
      request.auth = { userId: 'user-fallback' };
      next();
    });
    const limiters = createEndpointRateLimiters();
    app.get('/profile', ...limiters['profile-read'], (_req, res) => res.status(200).end());

    for (let index = 0; index < 3; index += 1) {
      const response = await request(app).get('/profile')
        .set('X-Forwarded-For', `198.51.100.${index}`);
      expect(response.status).toBe(200);
    }
  });
});
