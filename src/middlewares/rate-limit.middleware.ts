import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from './rate-limit-store';

const WINDOW_MS = 60_000;

export const globalRateLimit = rateLimit({
  windowMs: WINDOW_MS,
  store: createRateLimitStore(`global:ip:${WINDOW_MS}`, WINDOW_MS),
  limit: 120,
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
