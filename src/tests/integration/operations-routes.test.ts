import request from 'supertest';
import session from 'express-session';
import { createApp } from '../../app';

function makeApp(metrics?: { production: boolean; token?: string }) {
  return createApp({
    frontendUrl: 'http://localhost:5173',
    trustProxyHops: 0,
    sessionMiddleware: session({
      secret: 'integration-test-session-secret-with-more-than-32-characters',
      resave: false,
      saveUninitialized: false,
    }),
    metrics,
  });
}

describe('metrics endpoint protection', () => {
  it('stays public in development and test', async () => {
    const response = await request(makeApp()).get('/metrics');
    expect(response.status).toBe(200);
    expect(response.text).toContain('cfai_process_uptime_seconds');
  });

  it('hides metrics in production when no token is configured', async () => {
    const response = await request(makeApp({ production: true })).get('/metrics');
    expect(response.status).toBe(404);
  });

  it('requires a matching bearer token in production when configured', async () => {
    const app = makeApp({ production: true, token: 'metrics-secret' });
    expect((await request(app).get('/metrics')).status).toBe(401);
    expect((await request(app).get('/metrics').set('Authorization', 'Bearer wrong')).status).toBe(401);
    const ok = await request(app).get('/metrics').set('Authorization', 'Bearer metrics-secret');
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('cfai_process_uptime_seconds');
  });
});
