import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';
import { createRateLimitStore } from './rate-limit-store';

const WINDOW_MS = 60_000;

const ipFloorLimiter = rateLimit({
  windowMs: WINDOW_MS,
  store: createRateLimitStore(`global:ip-floor:${WINDOW_MS}`, WINDOW_MS),
  limit: 600,
  keyGenerator: (request) => `ip:${ipKeyGenerator(request.ip || 'unknown')}`,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Try again later.',
      },
    });
  },
});

const userLimiter = rateLimit({
  windowMs: WINDOW_MS,
  store: createRateLimitStore(`global:user:${WINDOW_MS}`, WINDOW_MS),
  limit: 120,
  keyGenerator: (request) => `user:${userId(request) ?? 'anonymous'}`,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Try again later.',
      },
    });
  },
});

function userId(request: Request): string | undefined {
  return request.auth?.userId ?? request.session?.userId;
}

export const globalRateLimit: RequestHandler = (request, response, next) => {
  ipFloorLimiter(request, response, (error?: unknown) => {
    if (error) {
      next(error);
      return;
    }
    if (!userId(request)) {
      next();
      return;
    }
    userLimiter(request, response, next);
  });
};
