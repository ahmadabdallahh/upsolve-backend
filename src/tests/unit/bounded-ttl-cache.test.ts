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

  it('purges all expired entries on lookup', async () => {
    let now = 1_000;
    const subject = cache<string>({ ttlMs: 100, maxEntries: 10, now: () => now });

    await subject.getOrLoad('one', async () => '1');
    await subject.getOrLoad('two', async () => '2');
    now += 100;
    await subject.getOrLoad('three', async () => '3');

    const internals = subject as unknown as {
      entries: Map<string, unknown>;
      totalWeight: number;
    };
    expect([...internals.entries.keys()]).toEqual(['three']);
    expect(internals.totalWeight).toBe(1);
  });

  it('caches one oversized entry after evicting everything else, then evicts it on the next insert', async () => {
    const subject = cache<string>({
      maxEntries: 10,
      maxTotalWeight: 5,
      weight: (value) => value.length,
    });

    await subject.getOrLoad('small', async () => 'a');
    await subject.getOrLoad('large', async () => 'x'.repeat(10));

    const internals = subject as unknown as {
      entries: Map<string, unknown>;
      totalWeight: number;
    };
    expect([...internals.entries.keys()]).toEqual(['large']);
    expect(internals.totalWeight).toBe(10);
    await expect(subject.getOrLoad('large', async () => 'never')).resolves.toBe('x'.repeat(10));

    await subject.getOrLoad('next', async () => 'b');
    expect([...internals.entries.keys()]).toEqual(['next']);
    expect(internals.totalWeight).toBe(1);
  });
});
