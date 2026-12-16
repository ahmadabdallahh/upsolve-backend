import type { RequestHandler } from 'express';

const requestCounts = new Map<string, number>();

export const metricsMiddleware: RequestHandler = (request, response, next) => {
  response.on('finish', () => {
    const key = `method="${request.method}",status="${response.statusCode}"`;
    requestCounts.set(key, (requestCounts.get(key) ?? 0) + 1);
  });
  next();
};

export function renderMetrics(): string {
  const lines = [
    '# HELP cfai_http_requests_total Total HTTP requests by method and status.',
    '# TYPE cfai_http_requests_total counter',
  ];
  for (const [labels, count] of [...requestCounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`cfai_http_requests_total{${labels}} ${count}`);
  }
  lines.push(
    '# HELP cfai_process_uptime_seconds Process uptime in seconds.',
    '# TYPE cfai_process_uptime_seconds gauge',
    `cfai_process_uptime_seconds ${process.uptime()}`,
  );
  return `${lines.join('\n')}\n`;
}
