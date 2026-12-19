import type { Request, RequestHandler } from 'express';
import type { BackendHealth } from './health';

const requestCounts = new Map<string, number>();
const routeCounts = new Map<string, number>();
const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;

interface LatencySeries {
  method: string;
  route: string;
  buckets: number[];
  sum: number;
  count: number;
}

const latencySeries = new Map<string, LatencySeries>();

export const metricsMiddleware: RequestHandler = (request, response, next) => {
  const startedAt = process.hrtime.bigint();
  let recorded = false;
  response.on('finish', () => {
    if (recorded) return;
    recorded = true;
    const method = normalizeMethod(request.method);
    const status = String(response.statusCode);
    const key = `method="${escapeLabelValue(method)}",status="${escapeLabelValue(status)}"`;
    requestCounts.set(key, (requestCounts.get(key) ?? 0) + 1);

    const route = resolveMetricRoute(request);
    const routeKey = `method="${escapeLabelValue(method)}",route="${escapeLabelValue(route)}",status="${escapeLabelValue(status)}"`;
    routeCounts.set(routeKey, (routeCounts.get(routeKey) ?? 0) + 1);

    const elapsedSeconds = Number(process.hrtime.bigint() - startedAt) / 1_000_000_000;
    const seriesKey = `${method}\u0000${route}`;
    let series = latencySeries.get(seriesKey);
    if (!series) {
      series = { method, route, buckets: DURATION_BUCKETS.map(() => 0), sum: 0, count: 0 };
      latencySeries.set(seriesKey, series);
    }
    series.sum += elapsedSeconds;
    series.count += 1;
    for (let index = 0; index < DURATION_BUCKETS.length; index += 1) {
      if (elapsedSeconds <= DURATION_BUCKETS[index]!) series.buckets[index] = (series.buckets[index] ?? 0) + 1;
    }
  });
  next();
};

const KNOWN_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);

export function normalizeMethod(method: string): string {
  const upper = method.toUpperCase();
  return KNOWN_METHODS.has(upper) ? upper : 'OTHER';
}

export function normalizeRouteLabel(path: string): string {
  let clean = (path.split('?')[0] || '/').trim();
  if (!clean.startsWith('/')) clean = `/${clean}`;
  clean = clean.replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi,
    ':id',
  );
  clean = clean.replace(/\/\d+(?=\/|$)/g, '/:id');
  return clean.slice(0, 200);
}

export function resolveMetricRoute(request: Request): string {
  const routePath = (request as Request & { route?: { path?: unknown } }).route?.path;
  if (typeof routePath === 'string' && routePath.length > 0) {
    const baseUrl = (request as Request & { baseUrl?: string }).baseUrl ?? '';
    return normalizeRouteLabel(`${baseUrl}${routePath}`);
  }
  const raw = request.originalUrl || request.url || request.path || '/';
  return normalizeRouteLabel(raw);
}

export function escapeLabelValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n');
}

function renderHistogram(lines: string[]): void {
  lines.push(
    '# HELP cfai_http_request_duration_seconds HTTP request latency in seconds.',
    '# TYPE cfai_http_request_duration_seconds histogram',
  );
  const seriesList = [...latencySeries.values()].sort((a, b) => (
    `${a.method}${a.route}`.localeCompare(`${b.method}${b.route}`)
  ));
  for (const series of seriesList) {
    const labels = `method="${escapeLabelValue(series.method)}",route="${escapeLabelValue(series.route)}"`;
    for (let index = 0; index < DURATION_BUCKETS.length; index += 1) {
      lines.push(
        `cfai_http_request_duration_seconds_bucket{${labels},le="${DURATION_BUCKETS[index]}"} ${series.buckets[index] ?? 0}`,
      );
    }
    lines.push(`cfai_http_request_duration_seconds_bucket{${labels},le="+Inf"} ${series.count}`);
    lines.push(`cfai_http_request_duration_seconds_sum{${labels}} ${series.sum}`);
    lines.push(`cfai_http_request_duration_seconds_count{${labels}} ${series.count}`);
  }
}

function renderHealth(lines: string[], health: BackendHealth): void {
  lines.push(
    '# HELP cfai_db_up Database backend reachability.',
    '# TYPE cfai_db_up gauge',
    `cfai_db_up ${health.database.status === 'ok' ? 1 : 0}`,
    '# HELP cfai_db_pool_connections PostgreSQL pool connection counts.',
    '# TYPE cfai_db_pool_connections gauge',
    `cfai_db_pool_connections{state="total"} ${health.database.pool.total}`,
    `cfai_db_pool_connections{state="idle"} ${health.database.pool.idle}`,
    `cfai_db_pool_connections{state="waiting"} ${health.database.pool.waiting}`,
    `cfai_db_pool_connections{state="max"} ${health.database.pool.max ?? 0}`,
    '# HELP cfai_mail_outbox_rows Current mail outbox rows by status.',
    '# TYPE cfai_mail_outbox_rows gauge',
    `cfai_mail_outbox_rows{status="pending"} ${health.outbox.pending}`,
    `cfai_mail_outbox_rows{status="sent"} ${health.outbox.sent}`,
    `cfai_mail_outbox_rows{status="failed"} ${health.outbox.failed}`,
    '# HELP cfai_cache_up Cache backend reachability (1 up, 0 unavailable, NaN when disabled).',
    '# TYPE cfai_cache_up gauge',
    `cfai_cache_up{backend="redis"} ${health.cache.redis === 'disabled' ? 'NaN' : health.cache.redis === 'ok' ? 1 : 0}`,
    '# HELP cfai_cache_status Cache backend status.',
    '# TYPE cfai_cache_status gauge',
    `cfai_cache_status{backend="redis",status="${health.cache.redis}"} 1`,
  );
}

export function renderMetrics(health?: BackendHealth): string {
  const lines = [
    '# HELP cfai_http_requests_total Total HTTP requests by method and status.',
    '# TYPE cfai_http_requests_total counter',
  ];
  for (const [labels, count] of [...requestCounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`cfai_http_requests_total{${labels}} ${count}`);
  }

  lines.push(
    '# HELP cfai_http_route_requests_total Total HTTP requests by method, route, and status.',
    '# TYPE cfai_http_route_requests_total counter',
  );
  for (const [labels, count] of [...routeCounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`cfai_http_route_requests_total{${labels}} ${count}`);
  }
  renderHistogram(lines);

  lines.push(
    '# HELP cfai_process_uptime_seconds Process uptime in seconds.',
    '# TYPE cfai_process_uptime_seconds gauge',
    `cfai_process_uptime_seconds ${process.uptime()}`,
  );
  if (health) renderHealth(lines, health);
  return `${lines.join('\n')}\n`;
}
