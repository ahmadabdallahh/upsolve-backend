import type { CodeforcesClient } from '../../modules/codeforces/codeforces.client';
import {
  CachedCodeforcesClient,
  ANALYSIS_CACHE_MAX_PENDING_LOADS,
  ANALYSIS_CACHE_TTL_MS,
  estimateSubmissionBytes,
} from '../../modules/codeforces/codeforces-cache';
import type {
  NormalizedProfile,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../../modules/codeforces/normalizer';

function profile(handle = 'tourist'): NormalizedProfile {
  return {
    handle,
    rank: null,
    maxRank: null,
    rating: 3200,
    maxRating: 4000,
    contribution: 0,
    friendOfCount: 0,
    registrationTimeSeconds: null,
  };
}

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

function fakeClient(): jest.Mocked<CodeforcesClient> {
  return {
    getUserInfo: jest.fn(),
    getUserRating: jest.fn(),
    getUserStatus: jest.fn(),
  };
}

const signal = () => new AbortController().signal;

describe('CachedCodeforcesClient', () => {
  it('serves a cache hit without calling the loader again and returns copies', async () => {
    const inner = fakeClient();
    inner.getUserStatus.mockResolvedValue(submissions(2));
    const client = new CachedCodeforcesClient(inner);

    const first = await client.getUserStatus('Tourist', signal());
    const second = await client.getUserStatus(' tourist ', signal());
    first.push(submissions(1)[0]!);

    expect(inner.getUserStatus).toHaveBeenCalledTimes(1);
    expect(second).toHaveLength(2);
    await expect(client.getUserStatus('tourist', signal())).resolves.toHaveLength(2);
  });

  it('deduplicates concurrent loads for the same key', async () => {
    const inner = fakeClient();
    let resolveInfo: ((value: NormalizedProfile) => void) | undefined;
    inner.getUserInfo.mockImplementation(() => new Promise((resolve) => {
      resolveInfo = resolve;
    }));
    const client = new CachedCodeforcesClient(inner);

    const first = client.getUserInfo('tourist', signal());
    const second = client.getUserInfo('tourist', signal());
    resolveInfo?.(profile());

    await expect(Promise.all([first, second])).resolves.toEqual([profile(), profile()]);
    expect(inner.getUserInfo).toHaveBeenCalledTimes(1);
  });

  it('reloads after the TTL expires', async () => {
    let now = 1_000;
    const inner = fakeClient();
    inner.getUserInfo.mockResolvedValue(profile());
    const client = new CachedCodeforcesClient(inner, { now: () => now });

    await client.getUserInfo('tourist', signal());
    await client.getUserInfo('tourist', signal());
    expect(inner.getUserInfo).toHaveBeenCalledTimes(1);

    now += ANALYSIS_CACHE_TTL_MS;
    await client.getUserInfo('tourist', signal());
    expect(inner.getUserInfo).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest handle when the entry cap is reached', async () => {
    const inner = fakeClient();
    inner.getUserInfo.mockImplementation(async (handle) => profile(handle));
    const client = new CachedCodeforcesClient(inner, { maxEntries: 2 });

    await client.getUserInfo('one', signal());
    await client.getUserInfo('two', signal());
    await client.getUserInfo('three', signal());
    await client.getUserInfo('one', signal());

    expect(inner.getUserInfo).toHaveBeenCalledTimes(4);
  });

  it('evicts insertion-oldest handles to stay under the submission byte budget', async () => {
    const inner = fakeClient();
    inner.getUserStatus.mockImplementation(async () => submissions(2));
    const perHandleBytes = estimateSubmissionBytes(submissions(2));
    const client = new CachedCodeforcesClient(inner, {
      maxEntries: 10,
      maxBytes: perHandleBytes * 2,
    });

    await client.getUserStatus('one', signal());
    await client.getUserStatus('two', signal());
    await client.getUserStatus('three', signal());
    await client.getUserStatus('one', signal());

    expect(inner.getUserStatus).toHaveBeenCalledTimes(4);
  });

  it('purges expired entries across handles on lookup', async () => {
    let now = 1_000;
    const inner = fakeClient();
    inner.getUserInfo.mockImplementation(async (handle) => profile(handle));
    const client = new CachedCodeforcesClient(inner, { ttlMs: 100, now: () => now });

    await client.getUserInfo('one', signal());
    await client.getUserInfo('two', signal());
    now += 100;
    await client.getUserInfo('three', signal());

    const internals = client as unknown as {
      profileCache: { entries: Map<string, unknown>; totalWeight: number };
    };
    expect([...internals.profileCache.entries.keys()]).toEqual(['three']);
    expect(internals.profileCache.totalWeight).toBe(1);
  });

  it('rejects with CODEFORCES_BUSY when pending loads reach the cap', async () => {
    const inner = fakeClient();
    const resolvers: Array<(value: NormalizedProfile) => void> = [];
    inner.getUserInfo.mockImplementation(() => new Promise((resolve) => {
      resolvers.push(resolve);
    }));
    const client = new CachedCodeforcesClient(inner, { maxPendingLoads: 2 });

    const first = client.getUserInfo('one', signal());
    const second = client.getUserInfo('two', signal());
    await expect(client.getUserInfo('three', signal())).rejects.toMatchObject({
      status: 503,
      code: 'CODEFORCES_BUSY',
    });
    expect(ANALYSIS_CACHE_MAX_PENDING_LOADS).toBe(4);

    resolvers.forEach((resolve, index) => resolve(profile(index === 0 ? 'one' : 'two')));
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
  });

  it('does not cache failures', async () => {
    const inner = fakeClient();
    inner.getUserRating.mockRejectedValueOnce(new Error('boom'));
    inner.getUserRating.mockResolvedValue([] as NormalizedRatingChange[]);
    const client = new CachedCodeforcesClient(inner);

    await expect(client.getUserRating('tourist', signal())).rejects.toThrow('boom');
    await expect(client.getUserRating('tourist', signal())).resolves.toEqual([]);
    expect(inner.getUserRating).toHaveBeenCalledTimes(2);
  });

  it('keeps a shared load alive when the caller aborts', async () => {
    const inner = fakeClient();
    let resolveStatus: ((value: NormalizedSubmission[]) => void) | undefined;
    inner.getUserStatus.mockImplementation(() => new Promise((resolve) => {
      resolveStatus = resolve;
    }));
    const client = new CachedCodeforcesClient(inner);
    const controller = new AbortController();
    const reason = new Error('caller gone');

    const aborted = client.getUserStatus('tourist', controller.signal);
    controller.abort(reason);
    await expect(aborted).rejects.toBe(reason);

    resolveStatus?.(submissions(1));
    await expect(client.getUserStatus('tourist', signal())).resolves.toHaveLength(1);
    expect(inner.getUserStatus).toHaveBeenCalledTimes(1);
  });
});
