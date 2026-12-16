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
import { DEFAULT_SESSION_COOKIE } from './middlewares/authenticate.middleware';
import type { SessionCookieConfig } from './middlewares/authenticate.middleware';

interface AppDependencies {
  frontendUrl: string;
  trustProxyHops: number;
  sessionMiddleware: RequestHandler;
  sessionCookie?: SessionCookieConfig;
  authRouter?: Router;
  usersRouter?: Router;
  analysisRouter?: Router;
}

export function createApp(dependencies: AppDependencies): express.Express {
  const app = express();
  app.locals.sessionCookie = dependencies.sessionCookie ?? DEFAULT_SESSION_COOKIE;
  app.set('trust proxy', dependencies.trustProxyHops);
  app.disable('x-powered-by');
  app.use(requestIdMiddleware);
  app.use(helmet());
  app.use(cors({
    origin: dependencies.frontendUrl,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Accept', 'Content-Type', 'Idempotency-Key', 'X-CSRF-Token'],
    exposedHeaders: ['X-Request-Id'],
  }));
  app.use(globalRateLimit);
  app.use(express.json({ limit: '100kb', strict: true }));
  app.use(dependencies.sessionMiddleware);
  app.get(
    '/api/v1/auth/csrf',
    ...endpointRateLimiters.csrf,
    createCsrfTokenHandler(dependencies.frontendUrl),
  );
  app.use('/api/v1', createCsrfProtection(dependencies.frontendUrl));
  if (dependencies.authRouter) app.use('/api/v1/auth', dependencies.authRouter);
  if (dependencies.usersRouter) app.use('/api/v1/users', dependencies.usersRouter);
  if (dependencies.analysisRouter) app.use('/api/v1/analyses', dependencies.analysisRouter);
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);
  return app;
}
