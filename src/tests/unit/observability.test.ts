import express from 'express';
import request from 'supertest';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { escapeLabelValue, metricsMiddleware, normalizeMethod, renderMetrics } from '../../modules/ops/metrics';
import type { BackendHealth } from '../../modules/ops/health';

const health: BackendHealth = {
  database: { status: 'ok', pool: { total: 3, idle: 2, waiting: 0, max: 10 } },
  outbox: { status: 'ok', pending: 4, sent: 7, failed: 1 },
  cache: { redis: 'unavailable' },
  mail: {
    active: 'agentboxd',
    order: ['agentboxd', 'resend', 'smtp'],
    configured: ['agentboxd', 'resend', 'smtp'],
    lastSuccessAt: null,
    lastErrorAt: null,
    lastErrorProvider: null,
    providers: [
      { name: 'agentboxd', configured: true, lastSuccessAt: null, lastErrorAt: null },
    ],
  },
};

describe('500-level error observability', () => {
  it('logs sanitized stack, message, and PostgreSQL SQLSTATE but returns only a generic envelope', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = express();
    app.get('/boom', () => {
      const error = Object.assign(new Error('secret token=abc123 failed on table users'), {
        code: '23505',
      });
      error.stack = `${error.name}: ${error.message}\n    at handler (${process.cwd()}/src/boom.ts:1:1)\n    at Bearer abc.def.ghi`;
      throw error;
    });
    app.use(errorMiddleware);
    try {
      const response = await request(app).get('/boom');
      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
      });
      expect(JSON.stringify(response.body)).not.toContain('23505');
      expect(JSON.stringify(response.body)).not.toContain('/src/boom.ts');

      const entry = JSON.parse(String(errorSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
      expect(entry).toMatchObject({
        event: 'http.request_failed',
        statusCode: 500,
        errorName: 'Error',
        errorCode: '23505',
        pgCode: '23505',
        sqlState: '23505',
      });
      expect(String(entry.errorMessage)).toContain('token=[redacted]');
      expect(String(entry.errorStack)).toContain('src/boom.ts');
      expect(String(entry.errorStack)).not.toContain(process.cwd());
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('route, latency, and backend health metrics', () => {
  it('records route counters and latency histograms with bounded route labels', async () => {
    const app = express();
    app.use(metricsMiddleware);
    app.get('/users/:id', (_req, res) => { res.status(204).end(); });
    const response = await request(app).get('/users/fc2ca7ec-42b7-4e31-b71d-76df5f5272ac');
    expect(response.status).toBe(204);
    await new Promise((resolve) => setImmediate(resolve));

    const metrics = renderMetrics(health);
    expect(metrics).toContain('cfai_http_route_requests_total{method="GET",route="/users/:id",status="204"}');
    expect(metrics).toContain('cfai_http_request_duration_seconds_bucket{method="GET",route="/users/:id",le="0.005"}');
    expect(metrics).toContain('cfai_http_request_duration_seconds_count{method="GET",route="/users/:id"}');
    expect(metrics).toContain('cfai_db_pool_connections{state="total"} 3');
    expect(metrics).toContain('cfai_db_pool_connections{state="max"} 10');
    expect(metrics).toContain('cfai_mail_outbox_rows{status="pending"} 4');
    expect(metrics).toContain('cfai_cache_up{backend="redis"} 0');
    expect(metrics).toContain('cfai_cache_status{backend="redis",status="unavailable"} 1');
    expect(normalizeMethod('get')).toBe('GET');
    expect(escapeLabelValue('a"b')).toBe('a\\"b');
  });
});
