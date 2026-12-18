import { BoundedTtlCache } from '../../modules/codeforces/bounded-ttl-cache';
import type { BoundedCacheOptions } from '../../modules/codeforces/bounded-ttl-cache';

function cache<T>(overrides: Partial<BoundedCacheOptions<T>> = {}) {
  return new BoundedTtlCache<T>({
    ttlMs: 1_000,
    maxEntries: 10,
    maxPendingLoads: 2,
    now: Date.now,
    ...overrides,
  });
}

describe('BoundedTtlCache', () => {
  it('times out a hung loader that ignores abort and frees the pending slot', async () => {
    const subject = cache<string>({ maxPendingLoads: 1, timeoutMs: 20 });
    const hung = jest.fn(() => new Promise<string>(() => undefined));

    await expect(subject.getOrLoad('hung', hung)).rejects.toMatchObject({
      status: 504,
      code: 'CODEFORCES_TIMEOUT',
    });

    const healthy = jest.fn().mockResolvedValue('ok');
    await expect(subject.getOrLoad('next', healthy)).resolves.toBe('ok');
    expect(healthy).toHaveBeenCalledTimes(1);
  });

  it('wraps a synchronous loader throw and releases the pending slot', async () => {
    const subject = cache<string>({ maxPendingLoads: 1 });
    const throwing = jest.fn(() => {
      throw new Error('sync boom');
    });

    await expect(subject.getOrLoad('boom', throwing)).rejects.toThrow('sync boom');

    const healthy = jest.fn().mockResolvedValue('ok');
    await expect(subject.getOrLoad('next', healthy)).resolves.toBe('ok');
    expect(healthy).toHaveBeenCalledTimes(1);
  });

  it('purges an expired entry when getFresh sees it', async () => {
    let now = 1_000;
    const subject = cache<string>({ ttlMs: 100, now: () => now });

    await subject.getOrLoad('old', async () => 'value');
    now += 100;
    const failing = jest.fn().mockRejectedValue(new Error('reload failed'));
    await expect(subject.getOrLoad('old', failing)).rejects.toThrow('reload failed');

    const internals = subject as unknown as {
      entries: Map<string, unknown>;
      totalWeight: number;
    };
    expect(internals.entries.has('old')).toBe(false);
    expect(internals.totalWeight).toBe(0);
  });
});
