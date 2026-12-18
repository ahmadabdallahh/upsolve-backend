import { CodeforcesError } from '../../utils/application-error';
import type { CodeforcesClient } from './codeforces.client';
import { BoundedTtlCache } from './bounded-ttl-cache';
import type {
  NormalizedContestMetadata,
  NormalizedProfile,
  NormalizedRatingChange,
  NormalizedSubmission,
} from './normalizer';

export const ANALYSIS_CACHE_TTL_MS = 15 * 60_000;
export const ANALYSIS_CACHE_MAX_ENTRIES = 100;
export const ANALYSIS_CACHE_MAX_SUBMISSIONS = 500_000;
export const ANALYSIS_CACHE_MAX_PENDING_LOADS = 4;

export interface CodeforcesCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  maxSubmissions?: number;
  maxPendingLoads?: number;
  now?: () => number;
}

export class CachedCodeforcesClient implements CodeforcesClient {
  private readonly profileCache: BoundedTtlCache<NormalizedProfile>;
  private readonly ratingCache: BoundedTtlCache<NormalizedRatingChange[]>;
  private readonly statusCache: BoundedTtlCache<NormalizedSubmission[]>;

  constructor(
    private readonly inner: CodeforcesClient & {
      getContestList?: (signal: AbortSignal) => Promise<NormalizedContestMetadata[]>;
    },
    options: CodeforcesCacheOptions = {},
  ) {
    const ttlMs = options.ttlMs ?? ANALYSIS_CACHE_TTL_MS;
    const maxEntries = options.maxEntries ?? ANALYSIS_CACHE_MAX_ENTRIES;
    const maxPendingLoads = options.maxPendingLoads ?? ANALYSIS_CACHE_MAX_PENDING_LOADS;
    const now = options.now ?? Date.now;
    const common = { ttlMs, maxEntries, maxPendingLoads, now };
    this.profileCache = new BoundedTtlCache<NormalizedProfile>(common);
    this.ratingCache = new BoundedTtlCache<NormalizedRatingChange[]>(common);
    this.statusCache = new BoundedTtlCache<NormalizedSubmission[]>({
      ...common,
      maxTotalWeight: options.maxSubmissions ?? ANALYSIS_CACHE_MAX_SUBMISSIONS,
      weight: (value) => value.length,
    });
  }

  getUserInfo(handle: string, signal: AbortSignal): Promise<NormalizedProfile> {
    return this.run(
      this.profileCache,
      handle,
      (loadSignal) => this.inner.getUserInfo(handle.trim(), loadSignal),
      signal,
    ).then((profile) => ({ ...profile }));
  }

  getUserRating(handle: string, signal: AbortSignal): Promise<NormalizedRatingChange[]> {
    return this.run(
      this.ratingCache,
      handle,
      (loadSignal) => this.inner.getUserRating(handle.trim(), loadSignal),
      signal,
    ).then((changes) => [...changes]);
  }

  getUserStatus(handle: string, signal: AbortSignal): Promise<NormalizedSubmission[]> {
    return this.run(
      this.statusCache,
      handle,
      (loadSignal) => this.inner.getUserStatus(handle.trim(), loadSignal),
      signal,
    ).then((submissions) => [...submissions]);
  }

  getContestList(signal: AbortSignal): Promise<NormalizedContestMetadata[]> {
    if (!this.inner.getContestList) {
      return Promise.reject(new CodeforcesError('CODEFORCES_UNAVAILABLE'));
    }
    return this.inner.getContestList(signal);
  }

  private run<T>(
    cache: BoundedTtlCache<T>,
    handle: string,
    loader: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    if (signal.aborted) return Promise.reject(abortReason(signal));
    const shared = cache.getOrLoad(handle.trim().toLowerCase(), loader);
    if (signal.aborted) return Promise.reject(abortReason(signal));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(abortReason(signal));
      signal.addEventListener('abort', onAbort, { once: true });
      shared.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}
