import { MemoryStore } from 'express-rate-limit';
import type { ClientRateLimitInfo, IncrementResponse, Options, Store } from 'express-rate-limit';
import { getSharedRedis, markSharedRedisFailure, REDIS_COMMAND_TIMEOUT_MS } from '../config/redis';
import type { RateLimitRedis } from '../config/redis';
import { logger } from '../utils/logger';

export const INCREMENT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if hits == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {hits, ttl}
`;

export const GET_SCRIPT = `
local hits = redis.call('GET', KEYS[1])
if not hits then return {0, -2} end
return {tonumber(hits), redis.call('PTTL', KEYS[1])}
`;

export const DECREMENT_SCRIPT = `
local hits = redis.call('GET', KEYS[1])
if not hits then return 0 end
local current = tonumber(hits)
if current <= 1 then redis.call('DEL', KEYS[1]) return 0 end
redis.call('DECR', KEYS[1])
return current - 1
`;

export const RESET_SCRIPT = `return redis.call('DEL', KEYS[1])`;

export const RESET_ALL_SCRIPT = `
local cursor = '0'
local removed = 0
repeat
  local result = redis.call('SCAN', cursor, 'MATCH', ARGV[1], 'COUNT', 100)
  cursor = result[1]
  local keys = result[2]
  if #keys > 0 then removed = removed + redis.call('DEL', unpack(keys)) end
until cursor == '0'
return removed
`;

interface StoreOptions {
  windowMs?: number;
  getRedis?: () => Promise<RateLimitRedis | undefined>;
  logWarning?: (event: string) => void;
  resolveTimeoutMs?: number;
  commandTimeoutMs?: number;
  failClosed?: boolean;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Redis lookup timed out.'));
      }, timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function parsePair(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length < 2) return undefined;
  const hits = Number(value[0]);
  const ttl = Number(value[1]);
  if (!Number.isFinite(hits) || !Number.isFinite(ttl)) return undefined;
  return [hits, ttl];
}

function resetTimeFromTtl(ttl: number): Date | undefined {
  return ttl > 0 ? new Date(Date.now() + ttl) : undefined;
}

export class SharedRateLimitStore implements Store {
  readonly prefix: string;
  readonly localKeys = false;
  private readonly fallback = new MemoryStore();
  private readonly options: StoreOptions;
  private windowMs: number;
  private warned = false;

  constructor(prefix: string, options: StoreOptions = {}) {
    this.prefix = prefix;
    this.options = options;
    this.windowMs = options.windowMs ?? 60_000;
  }

  init(options: Options): void | Promise<void> {
    this.windowMs = options.windowMs ?? this.windowMs;
    return this.fallback.init?.(options);
  }

  private redisExpected(): boolean {
    return this.options.getRedis !== undefined || Boolean(process.env.REDIS_URL?.trim());
  }

  private blockedIncrement(): IncrementResponse {
    return {
      totalHits: Number.MAX_SAFE_INTEGER,
      resetTime: new Date(Date.now() + this.windowMs),
    };
  }

  private shouldFailClosed(): boolean {
    return this.options.failClosed === true && this.redisExpected();
  }

  async increment(key: string): Promise<IncrementResponse> {
    const redis = await this.resolveRedis();
    if (!redis) {
      return this.shouldFailClosed() ? this.blockedIncrement() : this.fallback.increment(key);
    }
    try {
      const pair = parsePair(await this.runCommand(redis, INCREMENT_SCRIPT, {
        keys: [this.redisKey(key)],
        arguments: [String(this.windowMs)],
      }));
      if (!pair) return this.shouldFailClosed() ? this.blockedIncrement() : this.fallback.increment(key);
      return { totalHits: pair[0], resetTime: resetTimeFromTtl(pair[1]) };
    } catch {
      this.warnOnce();
      return this.shouldFailClosed() ? this.blockedIncrement() : this.fallback.increment(key);
    }
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const redis = await this.resolveRedis();
    if (!redis) {
      if (this.shouldFailClosed()) {
        return { totalHits: Number.MAX_SAFE_INTEGER, resetTime: new Date(Date.now() + this.windowMs) };
      }
      return this.fallback.get?.(key);
    }
    try {
      const pair = parsePair(await this.runCommand(redis, GET_SCRIPT, {
        keys: [this.redisKey(key)],
        arguments: [],
      }));
      if (!pair || pair[0] <= 0) return undefined;
      return { totalHits: pair[0], resetTime: resetTimeFromTtl(pair[1]) };
    } catch {
      this.warnOnce();
      if (this.shouldFailClosed()) {
        return { totalHits: Number.MAX_SAFE_INTEGER, resetTime: new Date(Date.now() + this.windowMs) };
      }
      return this.fallback.get?.(key);
    }
  }

  async decrement(key: string): Promise<void> {
    const redis = await this.resolveRedis();
    if (!redis) return this.fallback.decrement(key);
    try {
      await this.runCommand(redis, DECREMENT_SCRIPT, { keys: [this.redisKey(key)], arguments: [] });
    } catch {
      this.warnOnce();
      await this.fallback.decrement(key);
    }
  }

  async resetKey(key: string): Promise<void> {
    const redis = await this.resolveRedis();
    if (!redis) return this.fallback.resetKey(key);
    try {
      await this.runCommand(redis, RESET_SCRIPT, { keys: [this.redisKey(key)], arguments: [] });
    } catch {
      this.warnOnce();
      await this.fallback.resetKey(key);
    }
  }

  async resetAll(): Promise<void> {
    const redis = await this.resolveRedis();
    if (!redis) return this.fallback.resetAll();
    try {
      await this.runCommand(redis, RESET_ALL_SCRIPT, {
        keys: [],
        arguments: [`${this.prefix}:*`],
      });
    } catch {
      this.warnOnce();
      await this.fallback.resetAll();
    }
  }

  async shutdown(): Promise<void> {
    await this.fallback.shutdown?.();
  }

  private async runCommand(
    redis: RateLimitRedis,
    script: string,
    options: { keys: string[]; arguments: string[] },
  ): Promise<unknown> {
    try {
      return await withTimeout(
        redis.eval(script, options),
        this.options.commandTimeoutMs ?? REDIS_COMMAND_TIMEOUT_MS,
      );
    } catch (error) {
      markSharedRedisFailure();
      throw error;
    }
  }

  private redisKey(key: string): string {
    return `${this.prefix}:${key}`;
  }

  private async resolveRedis(): Promise<RateLimitRedis | undefined> {
    try {
      const pending = this.options.getRedis
        ? this.options.getRedis()
        : getSharedRedis();
      return await withTimeout(pending, this.options.resolveTimeoutMs ?? 2_000);
    } catch {
      this.warnOnce();
      return undefined;
    }
  }

  private warnOnce(): void {
    if (this.warned) return;
    this.warned = true;
    if (this.options.logWarning) {
      this.options.logWarning('rate_limit.redis_unavailable');
    } else {
      logger.warn('rate_limit.redis_unavailable');
    }
  }
}

export function createRateLimitStore(
  prefix: string,
  windowMs: number,
  options: { failClosed?: boolean } = {},
): Store {
  return new SharedRateLimitStore(prefix, { windowMs, failClosed: options.failClosed });
}
