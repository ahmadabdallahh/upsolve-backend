import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';
import { createRateLimitStore } from './rate-limit-store';

type RateLimitCategory =
  | 'auth'
  | 'login'
  | 'two-factor'
  | 'oauth'
  | 'verification'
  | 'recovery'
  | 'csrf'
  | 'profile-read'
  | 'profile-write'
  | 'account-export'
  | 'analysis-create'
  | 'analysis-read'
  | 'analysis-write'
  | 'training-item-write'
  | 'training-plan-write'
  | 'training-sync-write';

interface RateLimitPolicy {
  windowMs: number;
  ipLimit: number;
  identityLimit?: number;
  identityKey?: (request: Request) => string;
  failClosed?: boolean;
  ipFailClosed?: boolean;
  identityFailClosed?: boolean;
  skipSuccessfulRequests?: boolean;
}

export interface RateLimitOverride {
  windowMs?: number;
  ipLimit?: number;
  identityLimit?: number;
  failClosed?: boolean;
  ipFailClosed?: boolean;
  identityFailClosed?: boolean;
  skipSuccessfulRequests?: boolean;
}

const policies: Record<RateLimitCategory, RateLimitPolicy> = {
  // Campus NAT friendly IP buckets; in-memory fallback keeps auth usable during a
  // Redis blip while identity buckets still cap per-account brute force.
  auth: {
    windowMs: 60_000,
    ipLimit: 30,
    failClosed: false,
  },
  login: {
    windowMs: 60_000,
    ipLimit: 30,
    identityLimit: 5,
    identityKey: accountKey,
    failClosed: false,
    skipSuccessfulRequests: true,
  },
  'two-factor': {
    windowMs: 15 * 60_000,
    ipLimit: 20,
    identityLimit: 5,
    identityKey: accountKey,
    failClosed: false,
    skipSuccessfulRequests: true,
  },
  oauth: { windowMs: 15 * 60_000, ipLimit: 30, failClosed: false },
  verification: {
    windowMs: 15 * 60_000,
    ipLimit: 20,
    identityLimit: 5,
    identityKey: accountKey,
    failClosed: false,
  },
  recovery: {
    windowMs: 15 * 60_000,
    ipLimit: 20,
    identityLimit: 5,
    identityKey: accountKey,
    failClosed: false,
    skipSuccessfulRequests: true,
  },
  csrf: { windowMs: 60_000, ipLimit: 60, failClosed: false },
  'profile-read': { windowMs: 60_000, ipLimit: 60, identityLimit: 60, identityKey: userKey },
  'profile-write': { windowMs: 60_000, ipLimit: 20, identityLimit: 20, identityKey: userKey },
  'account-export': { windowMs: 60 * 60_000, ipLimit: 20, identityLimit: 10, identityKey: userKey },
  'analysis-create': { windowMs: 60 * 60_000, ipLimit: 10, identityLimit: 3, identityKey: userKey },
  'analysis-read': { windowMs: 60_000, ipLimit: 60, identityLimit: 60, identityKey: userKey },
  'analysis-write': { windowMs: 60 * 60_000, ipLimit: 10, identityLimit: 10, identityKey: userKey },
  'training-item-write': { windowMs: 60 * 60_000, ipLimit: 120, identityLimit: 60, identityKey: userKey },
  'training-plan-write': { windowMs: 60 * 60_000, ipLimit: 6, identityLimit: 3, identityKey: userKey },
  'training-sync-write': { windowMs: 60 * 60_000, ipLimit: 20, identityLimit: 10, identityKey: userKey },
};

export function createEndpointRateLimiters(
  overrides: Partial<Record<RateLimitCategory, RateLimitOverride>> = {},
): Record<RateLimitCategory, RequestHandler[]> {
  return {
    auth: createCategoryLimiters('auth', overrides),
    login: createCategoryLimiters('login', overrides),
    'two-factor': createCategoryLimiters('two-factor', overrides),
    oauth: createCategoryLimiters('oauth', overrides),
    verification: createCategoryLimiters('verification', overrides),
    recovery: createCategoryLimiters('recovery', overrides),
    csrf: createCategoryLimiters('csrf', overrides),
    'profile-read': createCategoryLimiters('profile-read', overrides),
    'profile-write': createCategoryLimiters('profile-write', overrides),
    'account-export': createCategoryLimiters('account-export', overrides),
    'analysis-create': createCategoryLimiters('analysis-create', overrides),
    'analysis-read': createCategoryLimiters('analysis-read', overrides),
    'analysis-write': createCategoryLimiters('analysis-write', overrides),
    'training-item-write': createCategoryLimiters('training-item-write', overrides),
    'training-plan-write': createCategoryLimiters('training-plan-write', overrides),
    'training-sync-write': createCategoryLimiters('training-sync-write', overrides),
  };
}

function createCategoryLimiters(
  category: RateLimitCategory,
  overrides: Partial<Record<RateLimitCategory, RateLimitOverride>>,
): RequestHandler[] {
  const policy = { ...policies[category], ...overrides[category] };
  const ipStoreOptions = {
    failClosed: policy.ipFailClosed ?? policy.failClosed ?? false,
    skipSuccessfulRequests: policy.skipSuccessfulRequests === true,
  };
  const identityStoreOptions = {
    failClosed: policy.identityFailClosed ?? policy.failClosed ?? false,
    skipSuccessfulRequests: policy.skipSuccessfulRequests === true,
  };
  const limiters = [
    createLimiter(
      `${category}:ip:${policy.windowMs}`,
      policy.windowMs,
      policy.ipLimit,
      undefined,
      ipStoreOptions,
    ),
  ];
  if (policy.identityLimit !== undefined && policy.identityKey) {
    limiters.push(createLimiter(
      `${category}:identity:${policy.windowMs}`,
      policy.windowMs,
      policy.identityLimit,
      policy.identityKey,
      identityStoreOptions,
    ));
  }
  return limiters;
}

export const endpointRateLimiters = createEndpointRateLimiters();

function createLimiter(
  prefix: string,
  windowMs: number,
  limit: number,
  keyGenerator?: (request: Request) => string,
  storeOptions: { failClosed?: boolean; skipSuccessfulRequests?: boolean } = {},
): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    store: createRateLimitStore(prefix, windowMs, { failClosed: storeOptions.failClosed }),
    ...(keyGenerator ? { keyGenerator } : {}),
    ...(storeOptions.skipSuccessfulRequests ? { skipSuccessfulRequests: true } : {}),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_request, response) => {
      response.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Try again later.',
        },
      });
    },
  });
}

function accountKey(request: Request): string {
  const body = isRecord(request.body) ? request.body : {};
  // Pre-auth we only have the submitted identifier; normalize case/whitespace so
  // username/email casing variants share one bucket (DB resolution is not available here).
  const value = typeof body.email === 'string'
    ? body.email
    : typeof body.identifier === 'string' ? body.identifier : '';
  return `account:${value.trim().toLowerCase() || 'missing'}`;
}

function userKey(request: Request): string {
  const userId = request.auth?.userId ?? request.session?.userId;
  return userId ? `user:${userId}` : `anonymous:${ipKeyGenerator(request.ip || 'unknown')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
