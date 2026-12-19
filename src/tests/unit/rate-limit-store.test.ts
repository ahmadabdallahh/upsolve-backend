import type { Options } from 'express-rate-limit';
import {
  DECREMENT_SCRIPT,
  GET_SCRIPT,
  INCREMENT_SCRIPT,
  RESET_ALL_SCRIPT,
  RESET_SCRIPT,
  SharedRateLimitStore,
} from '../../middlewares/rate-limit-store';

interface Entry {
  hits: number;
  expiresAt: number;
}

class FakeRedis {
  readonly data = new Map<string, Entry>();
  fail = false;
  evalCalls = 0;

  async eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown> {
    this.evalCalls += 1;
    if (this.fail) throw new Error('redis down');
    const key = options.keys[0] ?? '';
    const now = Date.now();
    const entry = this.data.get(key);
    if (entry && entry.expiresAt !== 0 && entry.expiresAt <= now) this.data.delete(key);
    const current = this.data.get(key);

    if (script === INCREMENT_SCRIPT) {
      const windowMs = Number(options.arguments[0]);
      if (!current) {
        this.data.set(key, { hits: 1, expiresAt: now + windowMs });
        return [1, windowMs];
      }
      current.hits += 1;
      if (current.expiresAt === 0 || current.expiresAt <= now) {
        current.expiresAt = now + windowMs;
        return [current.hits, windowMs];
      }
      return [current.hits, current.expiresAt - now];
    }
    if (script === GET_SCRIPT) {
      if (!current) return [0, -2];
      return [current.hits, current.expiresAt - now];
    }
    if (script === DECREMENT_SCRIPT) {
      if (!current) return 0;
      if (current.hits <= 1) {
        this.data.delete(key);
        return 0;
      }
      current.hits -= 1;
      return current.hits;
    }
    if (script === RESET_SCRIPT) {
      return this.data.delete(key) ? 1 : 0;
    }
    if (script === RESET_ALL_SCRIPT) {
      const prefix = options.arguments[0]?.replace(/\*$/, '') ?? '';
      let removed = 0;
      for (const existing of [...this.data.keys()]) {
        if (existing.startsWith(prefix)) {
          this.data.delete(existing);
          removed += 1;
        }
      }
      return removed;
    }
    throw new Error('unknown script');
  }

  expireAll(): void {
    for (const entry of this.data.values()) entry.expiresAt = Date.now() - 1;
  }
}

function createStore(
  redis: FakeRedis | undefined,
  windowMs = 1_000,
  logWarning = jest.fn(),
): { store: SharedRateLimitStore; logWarning: jest.Mock } {
  const store = new SharedRateLimitStore('test:ip', {
    windowMs,
    getRedis: async () => redis,
    logWarning,
  });
  store.init?.({ windowMs } as Options);
  return { store: store as SharedRateLimitStore, logWarning };
}

describe('SharedRateLimitStore', () => {
  it('increments in a fixed window and sets expiry', async () => {
    const redis = new FakeRedis();
    const { store } = createStore(redis);

    const first = await store.increment('client-a');
    expect(first.totalHits).toBe(1);
    expect(first.resetTime).toBeInstanceOf(Date);
    expect(first.resetTime!.getTime()).toBeGreaterThan(Date.now());

    const second = await store.increment('client-a');
    expect(second.totalHits).toBe(2);
    expect(await store.get('client-a')).toMatchObject({ totalHits: 2 });
    expect(redis.data.get('test:ip:client-a')?.hits).toBe(2);
  });

  it('starts a fresh window after expiry', async () => {
    const redis = new FakeRedis();
    const { store } = createStore(redis);

    await store.increment('client-a');
    await store.increment('client-a');
    redis.expireAll();

    const next = await store.increment('client-a');
    expect(next.totalHits).toBe(1);
  });

  it('resets a key and decrements until empty', async () => {
    const redis = new FakeRedis();
    const { store } = createStore(redis);

    await store.increment('client-a');
    await store.increment('client-a');
    await store.decrement('client-a');
    expect(await store.get('client-a')).toMatchObject({ totalHits: 1 });

    await store.decrement('client-a');
    expect(await store.get('client-a')).toBeUndefined();

    await store.increment('client-a');
    await store.resetKey('client-a');
    expect(await store.get('client-a')).toBeUndefined();
    expect(redis.data.size).toBe(0);
  });

  it('resets all keys for its own prefix only', async () => {
    const redis = new FakeRedis();
    redis.data.set('other:ip:x', { hits: 3, expiresAt: Date.now() + 1_000 });
    const { store } = createStore(redis);

    await store.increment('a');
    await store.resetAll();
    expect(redis.data.has('test:ip:a')).toBe(false);
    expect(redis.data.has('other:ip:x')).toBe(true);
  });

  it('falls back to memory store on errors and logs once', async () => {
    const redis = new FakeRedis();
    redis.fail = true;
    const { store, logWarning } = createStore(redis);

    expect((await store.increment('client-a')).totalHits).toBe(1);
    expect((await store.increment('client-a')).totalHits).toBe(2);
    expect(logWarning).toHaveBeenCalledTimes(1);
    expect(logWarning).toHaveBeenCalledWith('rate_limit.redis_unavailable');
  });

  it('falls back to memory store when Redis fails after a successful command', async () => {
    const redis = new FakeRedis();
    const { store, logWarning } = createStore(redis);

    expect((await store.increment('client-a')).totalHits).toBe(1);
    expect(redis.evalCalls).toBe(1);

    redis.fail = true;
    expect((await store.increment('client-a')).totalHits).toBe(1);
    expect((await store.increment('client-a')).totalHits).toBe(2);
    expect(logWarning).toHaveBeenCalledTimes(1);
    expect(logWarning).toHaveBeenCalledWith('rate_limit.redis_unavailable');
  });

  it('falls back immediately when a Redis command hangs after connecting', async () => {
    const logWarning = jest.fn();
    const hangingRedis = {
      eval: jest.fn(() => new Promise(() => undefined)),
    };
    const store = new SharedRateLimitStore('test:ip', {
      windowMs: 1_000,
      getRedis: async () => hangingRedis,
      logWarning,
      commandTimeoutMs: 10,
    });
    store.init?.({ windowMs: 1_000 } as Options);

    expect((await store.increment('client-a')).totalHits).toBe(1);
    expect((await store.increment('client-a')).totalHits).toBe(2);
    expect(hangingRedis.eval).toHaveBeenCalledTimes(2);
    expect(logWarning).toHaveBeenCalledTimes(1);
    expect(logWarning).toHaveBeenCalledWith('rate_limit.redis_unavailable');
  });

  it('repairs a missing ttl atomically', async () => {
    const redis = new FakeRedis();
    redis.data.set('test:ip:client-a', { hits: 4, expiresAt: 0 });
    const { store } = createStore(redis);

    const result = await store.increment('client-a');

    expect(result.totalHits).toBe(5);
    expect(result.resetTime).toBeInstanceOf(Date);
    const entry = redis.data.get('test:ip:client-a');
    expect(entry?.expiresAt).toBeGreaterThan(Date.now());
    expect(INCREMENT_SCRIPT).toContain('if hits == 1 or ttl < 0 then');
  });

  it('falls back to memory store when Redis lookup hangs', async () => {
    const logWarning = jest.fn();
    const store = new SharedRateLimitStore('test:ip', {
      windowMs: 1_000,
      getRedis: () => new Promise(() => undefined),
      logWarning,
      resolveTimeoutMs: 10,
    });
    store.init?.({ windowMs: 1_000 } as Options);

    expect((await store.increment('client-a')).totalHits).toBe(1);
    expect((await store.increment('client-a')).totalHits).toBe(2);
    expect(logWarning).toHaveBeenCalledTimes(1);
    expect(logWarning).toHaveBeenCalledWith('rate_limit.redis_unavailable');
  });

  it('falls back to memory store when no Redis is configured', async () => {
    const logWarning = jest.fn();
    const store = new SharedRateLimitStore('test:ip', {
      windowMs: 1_000,
      getRedis: async () => undefined,
      logWarning,
    });
    store.init?.({ windowMs: 1_000 } as Options);

    expect((await store.increment('client-a')).totalHits).toBe(1);
    expect((await store.increment('client-a')).totalHits).toBe(2);
    expect(logWarning).not.toHaveBeenCalled();
  });
});

describe('SharedRateLimitStore fail-closed mode', () => {
  it('blocks increments when Redis is unavailable or errors for fail-closed stores', async () => {
    const unavailable = new SharedRateLimitStore('auth:ip', {
      windowMs: 1_000,
      getRedis: async () => undefined,
      failClosed: true,
    });
    unavailable.init?.({ windowMs: 1_000 } as Options);
    expect((await unavailable.increment('client-a')).totalHits).toBe(Number.MAX_SAFE_INTEGER);

    const redis = new FakeRedis();
    redis.fail = true;
    const failing = new SharedRateLimitStore('login:ip', {
      windowMs: 1_000,
      getRedis: async () => redis,
      failClosed: true,
    });
    failing.init?.({ windowMs: 1_000 } as Options);
    expect((await failing.increment('client-a')).totalHits).toBe(Number.MAX_SAFE_INTEGER);
  });
});
