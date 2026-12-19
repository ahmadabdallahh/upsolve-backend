import { logger } from '../utils/logger';

/** Minimal Redis surface used by the rate-limit store (atomic via Lua). */
export interface RateLimitRedis {
  eval(
    script: string,
    options: { keys: string[]; arguments: string[] },
  ): Promise<unknown>;
}

interface SharedRedisClient {
  destroy(): void;
}

export const REDIS_CONNECT_TIMEOUT_MS = 2_000;
export const REDIS_COMMAND_TIMEOUT_MS = 500;
export const REDIS_FAILURE_BACKOFF_MS = 30_000;

export type SharedRedisHealth = 'ok' | 'unavailable' | 'disabled';

let clientPromise: Promise<RateLimitRedis | undefined> | undefined;
let client: SharedRedisClient | undefined;
let failureUntil = 0;
let loggedError = false;

function reportUnavailable(): void {
  if (loggedError) return;
  loggedError = true;
  logger.warn('redis.unavailable');
}

function destroyClient(target: SharedRedisClient): void {
  try {
    target.destroy();
  } catch {
    // Already destroyed or never opened.
  }
}

export function sharedRedisHealth(): SharedRedisHealth {
  if (!process.env.REDIS_URL?.trim()) return 'disabled';
  return failureUntil > Date.now() ? 'unavailable' : 'ok';
}

export function markSharedRedisFailure(): void {
  failureUntil = Date.now() + REDIS_FAILURE_BACKOFF_MS;
  reportUnavailable();
  const current = client;
  client = undefined;
  clientPromise = undefined;
  if (current) destroyClient(current);
}

function failIfCurrent(target: SharedRedisClient): void {
  if (client !== target) return;
  markSharedRedisFailure();
}

/**
 * Lazily connected shared Redis client, or undefined when REDIS_URL is unset.
 * Reads process.env lazily so tests importing middleware without full env do
 * not throw. Failures are bounded and cached briefly so callers fall back fast.
 */
export async function getSharedRedis(): Promise<RateLimitRedis | undefined> {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return undefined;
  if (failureUntil > Date.now()) return undefined;
  if (!clientPromise) {
    // Why: load lazily so importing middleware without REDIS_URL avoids redis client timers.
    const { createClient } = require('redis') as typeof import('redis');
    const redis = createClient({
      url,
      disableOfflineQueue: true,
      commandOptions: {
        timeout: REDIS_COMMAND_TIMEOUT_MS,
        rejectInFlight: true,
      },
      socket: {
        connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
        reconnectStrategy: false,
      },
    });
    client = redis;
    // Prevent unhandled 'error' events; details are logged once without secrets.
    redis.on('error', () => failIfCurrent(redis));
    redis.on('end', () => failIfCurrent(redis));

    let timeout: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new Error('Redis connect timed out.'));
      }, REDIS_CONNECT_TIMEOUT_MS);
      timeout.unref?.();
    });

    clientPromise = Promise.race([redis.connect(), timeoutPromise])
      .then(() => redis as unknown as RateLimitRedis)
      .catch(() => {
        if (client === redis) {
          markSharedRedisFailure();
        }
        return undefined;
      })
      .finally(() => {
        if (timeout) clearTimeout(timeout);
      });
  }
  return clientPromise;
}

export async function shutdownSharedRedis(): Promise<void> {
  const current = client;
  client = undefined;
  clientPromise = undefined;
  failureUntil = 0;
  if (current) destroyClient(current);
}

export function resetSharedRedisForTests(): void {
  const current = client;
  client = undefined;
  clientPromise = undefined;
  failureUntil = 0;
  loggedError = false;
  if (current) destroyClient(current);
}
