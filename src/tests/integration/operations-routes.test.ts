import request from 'supertest';
import session from 'express-session';
import { createApp } from '../../app';

function makeApp(
  metrics?: { production: boolean; token?: string },
  healthCheck?: () => Promise<import('../../modules/ops/health').BackendHealth>,
) {
  return createApp({
    frontendUrl: 'http://localhost:5173',
    trustProxyHops: 0,
    sessionMiddleware: session({
      secret: 'integration-test-session-secret-with-more-than-32-characters',
      resave: false,
      saveUninitialized: false,
    }),
    metrics,
    healthCheck,
  });
}

const health = {
  database: { status: 'ok' as const, pool: { total: 2, idle: 1, waiting: 0, max: 10 } },
  outbox: { status: 'ok' as const, pending: 1, sent: 2, failed: 0 },
  cache: { redis: 'disabled' as const },
  mail: {
    active: 'agentboxd' as const,
    order: ['agentboxd' as const, 'smtp' as const],
    configured: ['agentboxd' as const, 'smtp' as const],
    lastSuccessAt: null,
    lastErrorAt: null,
    lastErrorProvider: null,
    providers: [
      { name: 'agentboxd' as const, configured: true, lastSuccessAt: null, lastErrorAt: null },
      { name: 'smtp' as const, configured: true, lastSuccessAt: null, lastErrorAt: null },
    ],
  },
};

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

  it('exposes backend checks on readyz and health metrics on metrics when wired', async () => {
    const app = makeApp(undefined, async () => health);
    const ready = await request(app).get('/readyz');
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({ status: 'ready', checks: health });
    const metrics = await request(app).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('cfai_db_pool_connections{state="total"} 2');
    expect(metrics.text).toContain('cfai_mail_outbox_rows{status="pending"} 1');
    expect(metrics.text).toContain('cfai_cache_status{backend="redis",status="disabled"} 1');
  });

  it('requires a matching bearer token in production when configured', async () => {
    const app = makeApp({ production: true, token: 'metrics-secret' });
    expect((await request(app).get('/metrics')).status).toBe(401);
    expect((await request(app).get('/metrics').set('Authorization', 'Bearer wrong')).status).toBe(401);
    const ok = await request(app).get('/metrics').set('Authorization', 'Bearer metrics-secret');
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('cfai_process_uptime_seconds');
  });

  it('hides readyz check details in production unless a valid metrics bearer token is supplied', async () => {
    const noToken = makeApp({ production: true }, async () => health);
    expect((await request(noToken).get('/readyz')).body).toEqual({ status: 'ready' });

    const withToken = makeApp({ production: true, token: 'metrics-secret' }, async () => health);
    expect((await request(withToken).get('/readyz')).body).toEqual({ status: 'ready' });
    expect((await request(withToken).get('/readyz').set('Authorization', 'Bearer wrong')).body)
      .toEqual({ status: 'ready' });
    expect((await request(withToken).get('/readyz').set('Authorization', 'Bearer metrics-secret')).body)
      .toEqual({ status: 'ready', checks: health });
  });
});
