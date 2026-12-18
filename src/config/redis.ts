import { createClient } from 'redis';
import { logger } from '../utils/logger';

/** Minimal Redis surface used by the rate-limit store (atomic via Lua). */
export interface RateLimitRedis {
  eval(
    script: string,
    options: { keys: string[]; arguments: string[] },
  ): Promise<unknown>;
}

let clientPromise: Promise<RateLimitRedis> | undefined;
let loggedError = false;

function reportUnavailable(): void {
  if (loggedError) return;
  loggedError = true;
  logger.warn('redis.unavailable');
}

/**
 * Lazily connected shared Redis client, or undefined when REDIS_URL is unset.
 * Reads process.env lazily so tests importing middleware without full env do
 * not throw.
 */
export async function getSharedRedis(): Promise<RateLimitRedis | undefined> {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return undefined;
  if (!clientPromise) {
    const client = createClient({ url });
    // Prevent unhandled 'error' events; details are logged once without secrets.
    client.on('error', () => reportUnavailable());
    clientPromise = client
      .connect()
      .then(() => client as unknown as RateLimitRedis)
      .catch((error: unknown) => {
        clientPromise = undefined;
        reportUnavailable();
        throw error;
      });
  }
  return clientPromise;
}

export function resetSharedRedisForTests(): void {
  clientPromise = undefined;
  loggedError = false;
}
