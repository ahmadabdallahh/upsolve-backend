import { ContestCache, CONTEST_CACHE_TTL_MS } from '../../modules/contests/contest-cache';
import type { HandleContestData } from '../../modules/contests/contest-cache';

function handleData(handle: string): HandleContestData {
  return { handle, ratingChanges: [], submissions: [] };
}

describe('ContestCache', () => {
  it('caches per normalized handle until the TTL expires', async () => {
    let now = 1_000;
    const cache = new ContestCache({ ttlMs: CONTEST_CACHE_TTL_MS, now: () => now });
    const loader = jest.fn().mockResolvedValue(handleData('tourist'));

    await expect(cache.loadHandle('Tourist', loader)).resolves.toEqual(handleData('tourist'));
    await expect(cache.loadHandle(' tourist ', loader)).resolves.toEqual(handleData('tourist'));
    expect(loader).toHaveBeenCalledTimes(1);

    now += CONTEST_CACHE_TTL_MS;
    await cache.loadHandle('tourist', loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('deduplicates concurrent cache misses', async () => {
    const cache = new ContestCache();
    let resolveLoader: ((value: HandleContestData) => void) | undefined;
    const loader = jest.fn().mockImplementation(() => new Promise<HandleContestData>((resolve) => {
      resolveLoader = resolve;
    }));

    const first = cache.loadHandle('tourist', loader);
    const second = cache.loadHandle('tourist', loader);
    resolveLoader?.(handleData('tourist'));

    await expect(Promise.all([first, second])).resolves.toEqual([
      handleData('tourist'),
      handleData('tourist'),
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('evicts the oldest handle entry when the cache is bounded', async () => {
    const cache = new ContestCache({ maxEntries: 2 });
    const loader = jest.fn((handle: string) => Promise.resolve(handleData(handle)));

    await cache.loadHandle('one', () => loader('one'));
    await cache.loadHandle('two', () => loader('two'));
    await cache.loadHandle('three', () => loader('three'));
    await cache.loadHandle('one', () => loader('one'));

    expect(loader).toHaveBeenCalledTimes(4);
  });

  it('caches contest metadata separately until expiry', async () => {
    let now = 0;
    const cache = new ContestCache({ ttlMs: 100, now: () => now });
    const loader = jest.fn().mockResolvedValue(new Map());

    await cache.loadMetadata(loader);
    await cache.loadMetadata(loader);
    expect(loader).toHaveBeenCalledTimes(1);

    now = 100;
    await cache.loadMetadata(loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
