import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { createCsrfProtection, createCsrfTokenHandler } from '../../middlewares/csrf.middleware';
import { createEndpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';

const FRONTEND_ORIGIN = 'http://localhost:5173';

describe('CSRF protection', () => {
  let app: express.Express;

  beforeAll(() => {
    app = express();
    app.use(session({
      secret: 'test-session-secret-that-is-at-least-32-chars',
      resave: false,
      saveUninitialized: false,
    }));
    app.get('/token', createCsrfTokenHandler(FRONTEND_ORIGIN));
    app.use(createCsrfProtection(FRONTEND_ORIGIN));
    app.get('/safe', (_req, res) => res.status(200).end());
    app.post('/mutate', (_req, res) => res.status(204).end());
    app.use(errorMiddleware);
  });

  it('issues a private session token and accepts it only for the configured origin', async () => {
    const client = request.agent(app);
    const tokenResponse = await client.get('/token').set('Origin', FRONTEND_ORIGIN);
    const cookie = tokenResponse.headers['set-cookie']?.[0];
    const { csrfToken } = tokenResponse.body.data as { csrfToken: string };

    expect(tokenResponse.status).toBe(200);
    expect(tokenResponse.headers['cache-control']).toContain('no-store');
    expect(csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookie).toBeDefined();

    const response = await client
      .post('/mutate')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken);
    expect(response.status).toBe(204);
  });

  it('rejects unsafe requests with missing, invalid, or cross-origin credentials', async () => {
    const client = request.agent(app);
    const tokenResponse = await client.get('/token').set('Origin', FRONTEND_ORIGIN);
    const { csrfToken } = tokenResponse.body.data as { csrfToken: string };
    const requests = [
      () => client.post('/mutate').set('Origin', FRONTEND_ORIGIN),
      () => client.post('/mutate').set('Origin', FRONTEND_ORIGIN).set('X-CSRF-Token', 'wrong'),
      () => client.post('/mutate').set('Origin', 'https://attacker.example').set('X-CSRF-Token', csrfToken),
      () => client.post('/mutate').set('X-CSRF-Token', csrfToken),
    ];

    for (const sendRequest of requests) {
      const response = await sendRequest();
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ error: { code: 'CSRF_INVALID' } });
    }
  });

  it('does not require a token on safe methods and refuses token issuance to foreign origins', async () => {
    const safeResponse = await request(app).get('/safe');
    const deniedToken = await request(app).get('/token').set('Origin', 'https://attacker.example');

    expect(safeResponse.status).toBe(200);
    expect(deniedToken.status).toBe(403);
  });
});

describe('endpoint rate limits', () => {
  it('limits authentication requests by IP with the documented error shape', async () => {
    const app = express();
    const limiters = createEndpointRateLimiters({
      auth: { windowMs: 60_000, ipLimit: 2 },
    });
    app.use(limiters.auth);
    app.get('/', (_req, res) => res.status(200).end());

    expect((await request(app).get('/')).status).toBe(200);
    expect((await request(app).get('/')).status).toBe(200);
    const limited = await request(app).get('/');
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeTruthy();
    expect(limited.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  });

  it('applies normalized account limits independently of IP limits', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    const limiters = createEndpointRateLimiters({
      verification: { windowMs: 60_000, ipLimit: 5, identityLimit: 2 },
    });
    app.post('/verify', ...limiters.verification, (_req, res) => res.status(200).end());

    for (const ip of ['198.51.100.1', '198.51.100.2']) {
      expect((await request(app).post('/verify')
        .set('X-Forwarded-For', ip)
        .send({ email: '  Coder@Example.com ' })).status).toBe(200);
    }
    const limited = await request(app).post('/verify')
      .set('X-Forwarded-For', '198.51.100.3')
      .send({ email: 'coder@example.com' });
    expect(limited.status).toBe(429);
  });

  it('separates login, two-factor, and verification limits by normalized account and field', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    const limiters = createEndpointRateLimiters({
      login: { windowMs: 60_000, ipLimit: 5, identityLimit: 2, skipSuccessfulRequests: false },
      'two-factor': { windowMs: 60_000, ipLimit: 5, identityLimit: 2, skipSuccessfulRequests: false },
      verification: { windowMs: 60_000, ipLimit: 5, identityLimit: 2 },
    });
    app.post('/login', ...limiters.login, (_req, res) => res.status(200).end());
    app.post('/reactivate', ...limiters.login, (_req, res) => res.status(200).end());
    app.post('/two-factor', ...limiters['two-factor'], (_req, res) => res.status(200).end());
    app.post('/verify', ...limiters.verification, (_req, res) => res.status(200).end());

    expect((await request(app).post('/login')
      .set('X-Forwarded-For', '198.51.100.20')
      .send({ identifier: '  Coder@Example.com ', password: 'x' })).status).toBe(200);
    expect((await request(app).post('/login')
      .set('X-Forwarded-For', '198.51.100.21')
      .send({ identifier: 'coder@example.com', password: 'x' })).status).toBe(200);
    expect((await request(app).post('/login')
      .set('X-Forwarded-For', '198.51.100.22')
      .send({ identifier: 'CODER@example.com', password: 'x' })).status).toBe(429);
    expect((await request(app).post('/reactivate')
      .set('X-Forwarded-For', '198.51.100.23')
      .send({ email: 'coder@example.com', password: 'x' })).status).toBe(429);

    expect((await request(app).post('/two-factor')
      .set('X-Forwarded-For', '198.51.100.24')
      .send({ email: 'coder@example.com', code: '123456', challengeToken: 'token' })).status).toBe(200);
    expect((await request(app).post('/two-factor')
      .set('X-Forwarded-For', '198.51.100.25')
      .send({ email: 'coder@example.com', code: '123456', challengeToken: 'token' })).status).toBe(200);
    expect((await request(app).post('/two-factor')
      .set('X-Forwarded-For', '198.51.100.26')
      .send({ email: 'coder@example.com', code: '123456', challengeToken: 'token' })).status).toBe(429);

    expect((await request(app).post('/verify')
      .set('X-Forwarded-For', '198.51.100.27')
      .send({ email: 'coder@example.com' })).status).toBe(200);
  });

  it('uses NAT-friendly defaults, counts only failed login/two-factor attempts, and counts every recovery attempt', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    const limiters = createEndpointRateLimiters();
    app.post('/auth', ...limiters.auth, (_req, res) => res.status(200).end());
    app.post('/login', ...limiters.login, (req, res) => {
      res.status(req.body.password === 'ok' ? 200 : 401).end();
    });
    app.post('/recovery', ...limiters.recovery, (_req, res) => res.status(202).end());

    const authResponse = await request(app).post('/auth').set('X-Forwarded-For', '198.51.100.60');
    expect(authResponse.status).toBe(200);
    expect(authResponse.headers['ratelimit-policy']).toContain('30-in-1min');

    const loginResponse = await request(app).post('/login')
      .set('X-Forwarded-For', '198.51.100.61')
      .send({ identifier: 'Coder@Example.com', password: 'ok' });
    expect(loginResponse.status).toBe(200);
    expect(loginResponse.headers['ratelimit-policy']).toContain('30-in-1min');
    expect(loginResponse.headers['ratelimit-policy']).toContain('5-in-1min');

    for (let index = 0; index < 6; index += 1) {
      const success = await request(app).post('/login')
        .set('X-Forwarded-For', `198.51.100.${70 + index}`)
        .send({ identifier: ' coder@example.com ', password: 'ok' });
      expect(success.status).toBe(200);
    }
    for (let index = 0; index < 5; index += 1) {
      const failure = await request(app).post('/login')
        .set('X-Forwarded-For', `198.51.100.${80 + index}`)
        .send({ identifier: 'coder@example.com', password: 'bad' });
      expect(failure.status).toBe(401);
    }
    const locked = await request(app).post('/login')
      .set('X-Forwarded-For', '198.51.100.90')
      .send({ identifier: 'CODER@example.com', password: 'bad' });
    expect(locked.status).toBe(429);

    for (let index = 0; index < 5; index += 1) {
      const response = await request(app).post('/recovery')
        .set('X-Forwarded-For', `198.51.100.${100 + index}`);
      expect(response.status).toBe(202);
    }
    const recoveryLocked = await request(app).post('/recovery')
      .set('X-Forwarded-For', '198.51.100.105');
    expect(recoveryLocked.status).toBe(429);
  });

  it('defines NAT-friendly two-factor and recovery defaults', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    const limiters = createEndpointRateLimiters();
    app.post('/two-factor', ...limiters['two-factor'], (_req, res) => res.status(401).end());
    app.post('/recovery', ...limiters.recovery, (_req, res) => res.status(401).end());

    const twoFactor = await request(app).post('/two-factor')
      .set('X-Forwarded-For', '198.51.100.110')
      .send({ email: 'a@example.com' });
    expect(twoFactor.status).toBe(401);
    expect(twoFactor.headers['ratelimit-policy']).toContain('20-in-15min');
    expect(twoFactor.headers['ratelimit-policy']).toContain('5-in-15min');

    const recovery = await request(app).post('/recovery')
      .set('X-Forwarded-For', '198.51.100.111')
      .send({ email: 'a@example.com' });
    expect(recovery.status).toBe(401);
    expect(recovery.headers['ratelimit-policy']).toContain('20-in-15min');
    expect(recovery.headers['ratelimit-policy']).toContain('5-in-15min');
  });

  it('defines dedicated training write quotas for item writes and plan writes', async () => {
    const app = express();
    app.use((request, _response, next) => {
      request.auth = { userId: 'user-training' };
      next();
    });
    const limiters = createEndpointRateLimiters();
    app.patch('/item', ...limiters['training-item-write'], (_req, res) => res.status(200).end());
    app.post('/plan', ...limiters['training-plan-write'], (_req, res) => res.status(200).end());

    const item = await request(app).patch('/item');
    expect(item.status).toBe(200);
    expect(item.headers['ratelimit-policy']).toContain('120-in-1hr');
    expect(item.headers['ratelimit-policy']).toContain('60-in-1hr');

    const plan = await request(app).post('/plan');
    expect(plan.status).toBe(200);
    expect(plan.headers['ratelimit-policy']).toContain('6-in-1hr');
    expect(plan.headers['ratelimit-policy']).toContain('3-in-1hr');
  });

  it('limits training plan writes per user at the default identity quota', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use((request, _response, next) => {
      request.auth = { userId: 'user-plan' };
      next();
    });
    const limiters = createEndpointRateLimiters();
    app.post('/plan', ...limiters['training-plan-write'], (_req, res) => res.status(200).end());

    for (let index = 0; index < 3; index += 1) {
      expect((await request(app).post('/plan').set('X-Forwarded-For', `198.51.100.${index}`)).status)
        .toBe(200);
    }
    const limited = await request(app).post('/plan').set('X-Forwarded-For', '198.51.100.200');
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  });

  it('uses analysis-create defaults of 10/hour/user and 20/hour/IP', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use((request, _response, next) => {
      request.auth = { userId: 'user-analysis-default' };
      next();
    });
    const limiters = createEndpointRateLimiters();
    app.post('/analyses', ...limiters['analysis-create'], (_req, res) => res.status(201).end());

    const response = await request(app).post('/analyses').set('X-Forwarded-For', '198.51.100.10');
    expect(response.status).toBe(201);
    expect(response.headers['ratelimit-policy']).toContain('10-in-1hr');
    expect(response.headers['ratelimit-policy']).toContain('20-in-1hr');
  });

  it('applies user-specific analysis quotas across separate IP addresses', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use((_request, _response, next) => {
      _request.auth = { userId: 'user-123' };
      next();
    });
    const limiters = createEndpointRateLimiters({
      'analysis-create': { windowMs: 60_000, ipLimit: 5, identityLimit: 2 },
    });
    app.post('/analyses', ...limiters['analysis-create'], (_req, res) => res.status(201).end());

    for (const ip of ['198.51.100.11', '198.51.100.12']) {
      expect((await request(app).post('/analyses').set('X-Forwarded-For', ip)).status).toBe(201);
    }
    const limited = await request(app).post('/analyses').set('X-Forwarded-For', '198.51.100.13');
    expect(limited.status).toBe(429);
  });

  it('applies a per-email signup bucket independently of IP and NAT-friendly auth limits', async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    const limiters = createEndpointRateLimiters();
    app.post('/signup', ...limiters.signup, (_req, res) => res.status(202).end());

    for (let index = 0; index < 5; index += 1) {
      expect((await request(app).post('/signup')
        .set('X-Forwarded-For', `198.51.100.${41 + index}`)
        .send({ email: '  Victim@Example.com ' })).status).toBe(202);
    }
    const limited = await request(app).post('/signup')
      .set('X-Forwarded-For', '198.51.100.46')
      .send({ email: 'victim@example.com' });
    expect(limited.status).toBe(429);
    expect(limited.headers['ratelimit-policy']).toContain('30-in-15min');
    expect(limited.headers['ratelimit-policy']).toContain('5-in-15min');
  });
});
