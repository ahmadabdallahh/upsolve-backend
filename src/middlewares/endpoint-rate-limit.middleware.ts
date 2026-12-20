import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';
import { createRateLimitStore } from './rate-limit-store';

type RateLimitCategory =
  | 'auth'
  | 'signup'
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
  identityKey?: (request: Request) => string | Promise<string>;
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
  // Auth-sensitive categories fail closed when Redis is configured: an outage
  // must not multiply brute-force/signup budgets across serverless instances.
  auth: {
    windowMs: 60_000,
    ipLimit: 30,
    failClosed: true,
  },
  signup: {
    windowMs: 15 * 60_000,
    ipLimit: 30,
    identityLimit: 5,
    identityKey: accountKey,
    failClosed: true,
  },
  login: {
    windowMs: 60_000,
    ipLimit: 30,
    identityLimit: 5,
    identityKey: accountKey,
    failClosed: true,
    skipSuccessfulRequests: true,
  },
  'two-factor': {
    windowMs: 15 * 60_000,
    ipLimit: 20,
    identityLimit: 5,
    identityKey: accountKey,
    failClosed: true,
    skipSuccessfulRequests: true,
  },
  oauth: { windowMs: 15 * 60_000, ipLimit: 30, failClosed: true },
  verification: {
    windowMs: 15 * 60_000,
    ipLimit: 20,
    identityLimit: 5,
    identityKey: accountKey,
    failClosed: true,
  },
  recovery: {
    windowMs: 15 * 60_000,
    ipLimit: 20,
    identityLimit: 5,
    identityKey: accountKey,
    failClosed: true,
  },
  csrf: { windowMs: 60_000, ipLimit: 60, failClosed: true },
  'profile-read': { windowMs: 60_000, ipLimit: 60, identityLimit: 60, identityKey: userKey },
  'profile-write': { windowMs: 60_000, ipLimit: 20, identityLimit: 20, identityKey: userKey },
  'account-export': { windowMs: 60 * 60_000, ipLimit: 20, identityLimit: 10, identityKey: userKey },
  'analysis-create': { windowMs: 60 * 60_000, ipLimit: 20, identityLimit: 10, identityKey: userKey },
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
    signup: createCategoryLimiters('signup', overrides),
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
  keyGenerator?: (request: Request) => string | Promise<string>,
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

let accountIdentityResolver: ((identifier: string) => Promise<string | undefined>) | undefined;

/** Optional DB-backed canonicalizer so login by username and email share one identity bucket. */
export function setAccountIdentityResolver(
  resolver: ((identifier: string) => Promise<string | undefined>) | undefined,
): void {
  accountIdentityResolver = resolver;
}

async function accountKey(request: Request): Promise<string> {
  const body = isRecord(request.body) ? request.body : {};
  // Pre-auth we only have the submitted identifier; normalize case/whitespace so
  // casing variants share one bucket, and resolve username/email to one canonical value.
  const value = typeof body.email === 'string'
    ? body.email
    : typeof body.identifier === 'string' ? body.identifier : '';
  const normalized = value.trim().toLowerCase();
  if (!normalized) return 'account:missing';
  if (accountIdentityResolver) {
    try {
      const canonical = await accountIdentityResolver(normalized);
      if (canonical?.trim()) return `account:${canonical.trim().toLowerCase()}`;
    } catch {
      // Fail back to the normalized submitted value if lookup is unavailable.
    }
  }
  return `account:${normalized}`;
}

function userKey(request: Request): string {
  const userId = request.auth?.userId ?? request.session?.userId;
  return userId ? `user:${userId}` : `anonymous:${ipKeyGenerator(request.ip || 'unknown')}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
