import {
  ProblemsetCache,
  PROBLEMSET_CACHE_FAILURE_BACKOFF_MS,
  PROBLEMSET_CACHE_TTL_MS,
  estimateProblemBytes,
} from '../../modules/recommendations/problemset-cache';
import type { NormalizedProblem } from '../../modules/codeforces/normalizer';

function problem(identity: string): NormalizedProblem {
  const [contestId, index] = identity.split(':');
  return {
    contestId: Number(contestId),
    index: index ?? 'A',
    identity,
    title: `Problem ${identity}`,
    rating: 1200,
    tags: ['dp'],
    solvedCount: 1,
  };
}

describe('ProblemsetCache', () => {
  it('uses a 24 hour TTL and caches until expiry', async () => {
    let now = 1_000;
    const cache = new ProblemsetCache({ now: () => now });
    const loader = jest.fn().mockResolvedValue([problem('1:A')]);
    const signal = new AbortController().signal;

    await cache.load(loader, signal);
    await cache.load(loader, signal);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(PROBLEMSET_CACHE_TTL_MS).toBe(24 * 60 * 60_000);

    now += PROBLEMSET_CACHE_TTL_MS;
    await cache.load(loader, signal);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('returns copies so caller mutation cannot poison the cache', async () => {
    const loader = jest.fn().mockResolvedValue([problem('1:A')]);
    const cache = new ProblemsetCache();
    const signal = new AbortController().signal;

    const first = await cache.load(loader, signal);
    first[0]!.tags.push('mutated');
    first.push(problem('2:B'));

    const second = await cache.load(loader, signal);
    expect(second).toEqual([problem('1:A')]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent loads with single-flight', async () => {
    let resolveLoader: ((value: NormalizedProblem[]) => void) | undefined;
    const loader = jest.fn().mockImplementation(() => new Promise<NormalizedProblem[]>((resolve) => {
      resolveLoader = resolve;
    }));
    const cache = new ProblemsetCache();
    const signal = new AbortController().signal;

    const first = cache.load(loader, signal);
    const second = cache.load(loader, signal);
    resolveLoader?.([problem('1:A')]);

    await expect(Promise.all([first, second])).resolves.toEqual([
      [problem('1:A')],
      [problem('1:A')],
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('retries after failures when backoff is disabled', async () => {
    const loader = jest.fn()
      .mockRejectedValueOnce(new Error('upstream failed'))
      .mockResolvedValueOnce([problem('1:A')]);
    const cache = new ProblemsetCache({ failureBackoffMs: 0 });
    const signal = new AbortController().signal;

    await expect(cache.load(loader, signal)).rejects.toThrow('upstream failed');
    await expect(cache.load(loader, signal)).resolves.toEqual([problem('1:A')]);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('rejects quickly with the cached failure during backoff and retries after cooldown', async () => {
    let now = 1_000;
    const cache = new ProblemsetCache({ now: () => now, failureBackoffMs: 5_000 });
    const loader = jest.fn()
      .mockRejectedValueOnce(new Error('upstream failed'))
      .mockResolvedValueOnce([problem('1:A')]);
    const signal = new AbortController().signal;

    expect(PROBLEMSET_CACHE_FAILURE_BACKOFF_MS).toBe(60_000);
    await expect(cache.load(loader, signal)).rejects.toThrow('upstream failed');
    now += 4_999;
    await expect(cache.load(loader, signal)).rejects.toThrow('upstream failed');
    expect(loader).toHaveBeenCalledTimes(1);

    now += 1;
    await expect(cache.load(loader, signal)).resolves.toEqual([problem('1:A')]);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('times out the shared load with CODEFORCES_TIMEOUT and caches the failure during backoff', async () => {
    let now = 1_000;
    const loader = jest.fn()
      .mockImplementationOnce(() => new Promise<NormalizedProblem[]>(() => undefined))
      .mockResolvedValueOnce([problem('1:A')]);
    const cache = new ProblemsetCache({ timeoutMs: 10, now: () => now, failureBackoffMs: 5_000 });
    const signal = new AbortController().signal;

    await expect(cache.load(loader, signal)).rejects.toMatchObject({
      status: 504,
      code: 'CODEFORCES_TIMEOUT',
    });
    await expect(cache.load(loader, signal)).rejects.toMatchObject({
      status: 504,
      code: 'CODEFORCES_TIMEOUT',
    });
    expect(loader).toHaveBeenCalledTimes(1);

    now += 5_000;
    await expect(cache.load(loader, signal)).resolves.toEqual([problem('1:A')]);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('isolates caller aborts from the shared loader', async () => {
    let resolveLoader: ((value: NormalizedProblem[]) => void) | undefined;
    let loaderSignal: AbortSignal | undefined;
    const loader = jest.fn().mockImplementation((signal: AbortSignal) => {
      loaderSignal = signal;
      return new Promise<NormalizedProblem[]>((resolve) => {
        resolveLoader = resolve;
      });
    });
    const cache = new ProblemsetCache();
    const controller = new AbortController();
    const reason = new Error('caller cancelled');

    const abortedCaller = cache.load(loader, controller.signal);
    const activeCaller = cache.load(loader, new AbortController().signal);
    controller.abort(reason);

    await expect(abortedCaller).rejects.toBe(reason);
    expect(loaderSignal?.aborted).toBe(false);
    resolveLoader?.([problem('1:A')]);
    await expect(activeCaller).resolves.toEqual([problem('1:A')]);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('caps the cached catalog by problem count and estimated bytes', async () => {
    const problems = [problem('1:A'), problem('2:B'), problem('3:C')];
    const byCount = new ProblemsetCache({ maxProblems: 2 });
    const countLoader = jest.fn().mockResolvedValue(problems);
    const signal = new AbortController().signal;

    await expect(byCount.load(countLoader, signal)).resolves.toHaveLength(2);
    await expect(byCount.load(countLoader, signal)).resolves.toHaveLength(2);
    expect(countLoader).toHaveBeenCalledTimes(1);

    const maxBytes = estimateProblemBytes(problems[0]!) + estimateProblemBytes(problems[1]!);
    const byBytes = new ProblemsetCache({ maxBytes });
    const bytesLoader = jest.fn().mockResolvedValue(problems);

    await expect(byBytes.load(bytesLoader, signal)).resolves.toHaveLength(2);
  });

  it('takes ownership of the loaded catalog by freezing the stored copy', async () => {
    const loaded = [problem('1:A')];
    const cache = new ProblemsetCache();
    const signal = new AbortController().signal;

    await cache.load(jest.fn().mockResolvedValue(loaded), signal);

    const internals = cache as unknown as {
      entry: { value: NormalizedProblem[] };
    };
    expect(Object.isFrozen(internals.entry.value)).toBe(true);
    expect(Object.isFrozen(internals.entry.value[0])).toBe(true);
    expect(Object.isFrozen(internals.entry.value[0]!.tags)).toBe(true);
  });
});

describe('ProblemsetCache empty catalog handling', () => {
  it('does not cache an empty or all-malformed catalog for 24h and retries after backoff', async () => {
    let now = 1_000;
    const cache = new ProblemsetCache({ now: () => now, failureBackoffMs: 5_000 });
    const loader = jest.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ bad: true }] as unknown as NormalizedProblem[])
      .mockResolvedValueOnce([problem('1:A')]);
    const signal = new AbortController().signal;

    await expect(cache.load(loader, signal)).rejects.toMatchObject({
      status: 502,
      code: 'CODEFORCES_INVALID_RESPONSE',
    });
    now += 4_999;
    await expect(cache.load(loader, signal)).rejects.toMatchObject({
      status: 502,
      code: 'CODEFORCES_INVALID_RESPONSE',
    });
    expect(loader).toHaveBeenCalledTimes(1);

    now += 1;
    await expect(cache.load(loader, signal)).rejects.toMatchObject({
      status: 502,
      code: 'CODEFORCES_INVALID_RESPONSE',
    });
    expect(loader).toHaveBeenCalledTimes(2);

    now += 5_000;
    await expect(cache.load(loader, signal)).resolves.toEqual([problem('1:A')]);
    expect(loader).toHaveBeenCalledTimes(3);
  });
});
