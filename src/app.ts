import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Router } from 'express';
import type { RequestHandler } from 'express';
import { errorMiddleware } from './middlewares/error.middleware';
import { globalRateLimit } from './middlewares/rate-limit.middleware';
import { endpointRateLimiters } from './middlewares/endpoint-rate-limit.middleware';
import { createCsrfProtection, createCsrfTokenHandler } from './middlewares/csrf.middleware';
import { notFoundMiddleware } from './middlewares/not-found.middleware';
import { requestIdMiddleware } from './middlewares/request-id.middleware';
import { tracingMiddleware } from './middlewares/tracing.middleware';
import { metricsMiddleware, renderMetrics } from './modules/ops/metrics';
import type { BackendHealth } from './modules/ops/health';
import { safeEqual } from './utils/safe-equal';
import { DEFAULT_SESSION_COOKIE } from './middlewares/authenticate.middleware';
import { createSessionTrackingMiddleware } from './middlewares/session-tracking.middleware';
import type { SessionTracker } from './modules/users/sessions.types';
import type { SessionCookieConfig } from './middlewares/authenticate.middleware';

interface AppDependencies {
  frontendUrl: string;
  allowedOrigins?: readonly string[];
  trustProxyHops: number;
  sessionMiddleware: RequestHandler;
  sessionCookie?: SessionCookieConfig;
  readinessCheck?: () => Promise<void>;
  healthCheck?: () => Promise<BackendHealth>;
  authRouter?: Router;
  usersRouter?: Router;
  preferencesRouter?: Router;
  avatarRouter?: Router;
  aiSettingsRouter?: Router;
  aiUsageRouter?: Router;
  sessionTracker?: SessionTracker;
  analysisRouter?: Router;
  sharedAnalysisRouter?: Router;
  contestsRouter?: Router;
  adminRouter?: Router;
  coachRouter?: Router;
  trainingRouter?: Router;
  initialAdminMiddleware?: RequestHandler;
  metrics?: {
    production: boolean;
    token?: string;
  };
}

export const CORS_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
export const CORS_ALLOWED_HEADERS = [
  'Accept',
  'Content-Type',
  'Idempotency-Key',
  'X-CSRF-Token',
  'X-Request-Id',
  'X-Unsubscribe-Token',
  'traceparent',
];
export const CORS_EXPOSED_HEADERS = [
  'X-Request-Id',
  'X-Trace-Id',
  'traceparent',
  'Retry-After',
  'Content-Disposition',
];

export function createApp(dependencies: AppDependencies): express.Express {
  const app = express();
  const allowedOrigins = dependencies.allowedOrigins ?? [dependencies.frontendUrl];
  app.locals.sessionCookie = dependencies.sessionCookie ?? DEFAULT_SESSION_COOKIE;
  app.set('trust proxy', dependencies.trustProxyHops);
  app.disable('x-powered-by');
  app.use(tracingMiddleware);
  app.use(requestIdMiddleware);
  app.use(metricsMiddleware);
  app.use(helmet());
  app.use(cors({
    origin: [...allowedOrigins],
    credentials: true,
    methods: CORS_METHODS,
    allowedHeaders: CORS_ALLOWED_HEADERS,
    exposedHeaders: CORS_EXPOSED_HEADERS,
  }));
  app.use(express.json({ limit: '100kb', strict: true }));
  app.use(dependencies.sessionMiddleware);
  app.use(globalRateLimit);
  app.get('/healthz', (_request, response) => {
    response.status(200).json({ status: 'ok' });
  });
  app.get('/readyz', async (request, response) => {
    const metrics = dependencies.metrics;
    const includeDetail = !metrics?.production
      || hasValidBearer(request.get('authorization'), metrics.token);
    try {
      await dependencies.readinessCheck?.();
      if (!includeDetail) {
        response.status(200).json({ status: 'ready' });
        return;
      }
      const health = await dependencies.healthCheck?.().catch(() => undefined);
      response.status(200).json({ status: 'ready', ...(health ? { checks: health } : {}) });
    } catch {
      if (!includeDetail) {
        response.status(503).json({ status: 'not_ready' });
        return;
      }
      const health = await dependencies.healthCheck?.().catch(() => undefined);
      response.status(503).json({ status: 'not_ready', ...(health ? { checks: health } : {}) });
    }
  });
  app.get('/metrics', async (request, response) => {
    const metrics = dependencies.metrics;
    if (metrics?.production && !metrics.token) {
      response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Resource not found.' } });
      return;
    }
    if (metrics?.token) {
      if (!hasValidBearer(request.get('authorization'), metrics.token)) {
        response.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Authentication is required.' } });
        return;
      }
    }
    const health = await dependencies.healthCheck?.().catch(() => undefined);
    response.status(200).set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8').send(renderMetrics(health));
  });
  app.use(createSessionTrackingMiddleware(dependencies.sessionTracker));
  // API responses can include per-user data and CSRF tokens; routes may override
  // this header (for example SSE streaming).
  app.use('/api/v1', (_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store, private');
    next();
  });
  if (dependencies.initialAdminMiddleware) {
    app.use('/api/v1', dependencies.initialAdminMiddleware);
  }
  app.get(
    '/api/v1/auth/csrf',
    ...endpointRateLimiters.csrf,
    createCsrfTokenHandler(allowedOrigins),
  );
  app.use('/api/v1', createCsrfProtection(allowedOrigins));
  if (dependencies.authRouter) app.use('/api/v1/auth', dependencies.authRouter);
  if (dependencies.usersRouter) app.use('/api/v1/users', dependencies.usersRouter);
  if (dependencies.preferencesRouter) app.use('/api/v1/preferences', dependencies.preferencesRouter);
  if (dependencies.avatarRouter) app.use('/api/v1/avatars', dependencies.avatarRouter);
  if (dependencies.aiSettingsRouter) app.use('/api/v1/ai', dependencies.aiSettingsRouter);
  if (dependencies.aiUsageRouter) app.use('/api/v1/ai', dependencies.aiUsageRouter);
  if (dependencies.analysisRouter) app.use('/api/v1/analyses', dependencies.analysisRouter);
  if (dependencies.sharedAnalysisRouter) app.use('/api/v1/shared', dependencies.sharedAnalysisRouter);
  if (dependencies.contestsRouter) app.use('/api/v1/contests', dependencies.contestsRouter);
  if (dependencies.trainingRouter) app.use('/api/v1/training', dependencies.trainingRouter);
  if (dependencies.adminRouter) app.use('/api/v1/admin', dependencies.adminRouter);
  if (dependencies.coachRouter) app.use('/api/v1/coach', dependencies.coachRouter);
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);
  return app;
}

function hasValidBearer(header: string | undefined, token: string | undefined): boolean {
  if (!token) return false;
  const supplied = header?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  return safeEqual(supplied, token);
}
