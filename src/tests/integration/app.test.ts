import request from 'supertest';
import session from 'express-session';
import { createApp } from '../../app';

const FRONTEND_ORIGIN = 'http://localhost:5173';
const app = createApp({
  frontendUrl: FRONTEND_ORIGIN,
  trustProxyHops: 0,
  sessionMiddleware: session({
    secret: 'integration-test-session-secret-with-more-than-32-characters',
    resave: false,
    saveUninitialized: false,
  }),
});

describe('application HTTP boundary', () => {
  it('returns a request ID and the documented not-found envelope', async () => {
    const response = await request(app).get('/missing').set('Origin', FRONTEND_ORIGIN);

    expect(response.status).toBe(404);
    expect(response.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(response.headers['access-control-allow-origin']).toBe(FRONTEND_ORIGIN);
    expect(response.headers['access-control-expose-headers']).toContain('Retry-After');
    expect(response.headers['access-control-expose-headers']).toContain('Content-Disposition');
    expect(response.headers['strict-transport-security']).toContain('max-age=');
    expect(response.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('sets private no-store caching on all /api/v1 responses', async () => {
    const response = await request(app).get('/api/v1/missing');
    expect(response.status).toBe(404);
    expect(response.headers['cache-control']).toBe('no-store, private');
  });

  it('maps malformed and oversized JSON to safe client errors', async () => {
    const malformed = await request(app)
      .post('/')
      .set('Content-Type', 'application/json')
      .send('{');
    expect(malformed.status).toBe(400);
    expect(malformed.body).toMatchObject({ error: { code: 'BAD_REQUEST' } });

    const oversized = await request(app)
      .post('/')
      .send({ value: 'x'.repeat(110_000) });
    expect(oversized.status).toBe(413);
    expect(oversized.body).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } });

    const badCharset = await request(app)
      .post('/')
      .set('Content-Type', 'application/json; charset=latin1')
      .send('{}');
    expect(badCharset.status).toBe(415);
    expect(badCharset.body).toMatchObject({ error: { code: 'UNSUPPORTED_MEDIA_TYPE' } });

    const badEncoding = await request(app)
      .post('/')
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'compress')
      .send('{}');
    expect(badEncoding.status).toBe(415);
    expect(badEncoding.body).toMatchObject({ error: { code: 'UNSUPPORTED_MEDIA_TYPE' } });
  });

  it('allows tracing headers in CORS preflight', async () => {
    const response = await request(app)
      .options('/api/v1/auth/csrf')
      .set('Origin', FRONTEND_ORIGIN)
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'traceparent, X-Request-Id');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(FRONTEND_ORIGIN);
    expect(response.headers['access-control-allow-headers']?.toLowerCase()).toContain('traceparent');
    expect(response.headers['access-control-allow-headers']?.toLowerCase()).toContain('x-request-id');
  });

  it('runs initial admin middleware before the CSRF token route', async () => {
    const calls: string[] = [];
    const appWithBootstrap = createApp({
      frontendUrl: FRONTEND_ORIGIN,
      trustProxyHops: 0,
      sessionMiddleware: session({
        secret: 'integration-test-session-secret-with-more-than-32-characters',
        resave: false,
        saveUninitialized: false,
      }),
      initialAdminMiddleware: (_request, _response, next) => {
        calls.push('bootstrap');
        next();
      },
    });
    const response = await request(appWithBootstrap)
      .get('/api/v1/auth/csrf')
      .set('Origin', FRONTEND_ORIGIN);
    expect(response.status).toBe(200);
    expect(calls).toEqual(['bootstrap']);
  });

  it('wires a session-bound CSRF token endpoint and protects API mutations', async () => {
    const client = request.agent(app);
    const tokenResponse = await client
      .get('/api/v1/auth/csrf')
      .set('Origin', FRONTEND_ORIGIN);
    const csrfToken = tokenResponse.body.data.csrfToken as string;
    const rejected = await client
      .post('/api/v1/missing')
      .set('Origin', FRONTEND_ORIGIN);
    const acceptedByCsrf = await client
      .post('/api/v1/missing')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken);

    expect(tokenResponse.status).toBe(200);
    expect(tokenResponse.headers['cache-control']).toContain('no-store');
    expect(rejected.status).toBe(403);
    expect(acceptedByCsrf.status).toBe(404);
  });

  it('allows configured additional CORS and CSRF origins while rejecting others', async () => {
    const localOrigin = 'http://localhost:3001';
    const appWithOrigins = createApp({
      frontendUrl: FRONTEND_ORIGIN,
      allowedOrigins: [FRONTEND_ORIGIN, localOrigin],
      trustProxyHops: 0,
      sessionMiddleware: session({
        secret: 'integration-test-session-secret-with-more-than-32-characters',
        resave: false,
        saveUninitialized: false,
      }),
    });

    const preflight = await request(appWithOrigins)
      .options('/api/v1/auth/csrf')
      .set('Origin', localOrigin)
      .set('Access-Control-Request-Method', 'GET');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(localOrigin);

    const token = await request(appWithOrigins)
      .get('/api/v1/auth/csrf')
      .set('Origin', localOrigin);
    expect(token.status).toBe(200);

    const denied = await request(appWithOrigins)
      .get('/api/v1/auth/csrf')
      .set('Origin', 'https://attacker.example');
    expect(denied.status).toBe(403);
  });
});
