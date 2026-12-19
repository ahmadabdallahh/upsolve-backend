import type { NormalizedSubmission } from '../../modules/codeforces/normalizer';
import {
  ContestCache,
  CONTEST_CACHE_MAX_PENDING_LOADS,
  CONTEST_CACHE_TTL_MS,
} from '../../modules/contests/contest-cache';
import type { HandleContestData } from '../../modules/contests/contest-cache';

function submissions(count: number): NormalizedSubmission[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    creationTimeSeconds: 1_700_000_000 + index,
    contestId: 1,
    problemIndex: 'A',
    problemIdentity: '1:A',
    rating: null,
    tags: [],
    verdict: 'failed',
    language: null,
    participantType: null,
  }));
}

function handleData(handle: string, submissionCount = 0): HandleContestData {
  return { handle, ratingChanges: [], submissions: submissions(submissionCount) };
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

  it('evicts insertion-oldest handles to stay under the submission cap', async () => {
    const cache = new ContestCache({ maxEntries: 10, maxSubmissions: 4 });
    const loader = jest.fn((handle: string) => Promise.resolve(handleData(handle, 2)));

    await cache.loadHandle('one', () => loader('one'));
    await cache.loadHandle('two', () => loader('two'));
    await cache.loadHandle('three', () => loader('three'));
    await cache.loadHandle('two', () => loader('two'));

    expect(loader).toHaveBeenCalledTimes(3);
    await cache.loadHandle('one', () => loader('one'));
    expect(loader).toHaveBeenCalledTimes(4);
  });

  it('caps pending loads per cache while still reusing an existing pending key', async () => {
    const cache = new ContestCache({ maxPendingLoads: 2 });
    const resolvers: Array<(value: HandleContestData) => void> = [];
    const makeLoader = (handle: string) => jest.fn(() => new Promise<HandleContestData>((resolve) => {
      resolvers.push((value) => resolve(value));
    }));

    const first = cache.loadHandle('one', makeLoader('one'));
    const second = cache.loadHandle('two', makeLoader('two'));
    const existing = cache.loadHandle('one', makeLoader('one'));
    expect(existing).toBe(first);

    const thirdLoader = jest.fn().mockResolvedValue(handleData('three'));
    await expect(cache.loadHandle('three', thirdLoader)).rejects.toMatchObject({
      status: 503,
      code: 'CODEFORCES_BUSY',
      message: 'Too many Codeforces histories are loading. Retry shortly.',
    });
    expect(thirdLoader).not.toHaveBeenCalled();
    expect(CONTEST_CACHE_MAX_PENDING_LOADS).toBe(4);

    resolvers.forEach((resolve, index) => resolve(handleData(index === 0 ? 'one' : 'two')));
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
  });

  it('caches contest metadata separately until expiry and retains stale metadata', async () => {
    let now = 0;
    const cache = new ContestCache({ ttlMs: 100, now: () => now });
    const metadata = new Map([[
      1900,
      { contestId: 1900, startTimeSeconds: 1_700_000_000, durationSeconds: 7200 },
    ]]);
    const loader = jest.fn().mockResolvedValue(metadata);

    await cache.loadMetadata(loader);
    await cache.loadMetadata(loader);
    expect(loader).toHaveBeenCalledTimes(1);

    now = 100;
    expect(cache.getStaleMetadata()).toBe(metadata);
    await cache.loadMetadata(loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('purges expired handle entries on lookup while retaining stale metadata', async () => {
    let now = 0;
    const cache = new ContestCache({ ttlMs: 100, now: () => now });
    const loader = jest.fn((handle: string) => Promise.resolve(handleData(handle, 1)));
    const metadata = new Map([[
      1900,
      { contestId: 1900, startTimeSeconds: 1_700_000_000, durationSeconds: 7200 },
    ]]);

    await cache.loadHandle('one', () => loader('one'));
    await cache.loadHandle('two', () => loader('two'));
    await cache.loadMetadata(() => Promise.resolve(metadata));
    now = 100;

    const internals = cache as unknown as {
      handles: { entries: Map<string, unknown>; totalWeight: number };
    };
    await cache.loadHandle('three', () => loader('three'));

    expect([...internals.handles.entries.keys()]).toEqual(['three']);
    expect(internals.handles.totalWeight).toBe(1);
    expect(cache.getStaleMetadata()).toBe(metadata);
  });
});
