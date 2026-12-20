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

describe('rate limit Redis outage availability', () => {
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

  it('falls back to in-memory IP and identity buckets instead of blocking login', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    const limiters = createEndpointRateLimiters();
    app.post('/login', ...limiters.login, (_req, res) => res.status(200).end());

    for (let index = 0; index < 3; index += 1) {
      const response = await request(app).post('/login')
        .set('X-Forwarded-For', `198.51.100.${index}`)
        .send({ identifier: 'coder@example.com', password: 'ok' });
      expect(response.status).toBe(200);
    }
  });
});
