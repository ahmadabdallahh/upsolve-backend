import { HttpError } from '../../utils/application-error';
import type {
  NormalizedContestMetadata,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../codeforces/normalizer';

export const CONTEST_CACHE_TTL_MS = 15 * 60_000;
export const CONTEST_CACHE_MAX_ENTRIES = 100;
export const CONTEST_CACHE_MAX_SUBMISSIONS = 200_000;
export const CONTEST_CACHE_MAX_PENDING_LOADS = 4;

export interface HandleContestData {
  handle: string;
  ratingChanges: NormalizedRatingChange[];
  submissions: NormalizedSubmission[];
}

export type ContestMetadataMap = Map<number, NormalizedContestMetadata>;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface ContestCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  maxSubmissions?: number;
  maxPendingLoads?: number;
  now?: () => number;
}

interface TtlCacheOptions<T> {
  ttlMs: number;
  maxEntries: number;
  maxPendingLoads: number;
  now: () => number;
  maxTotalWeight?: number;
  weight?: (value: T) => number;
  purgeExpiredOnLookup?: boolean;
}

export class ContestCache {
  private readonly handles: TtlCache<HandleContestData>;
  private readonly metadata: TtlCache<ContestMetadataMap>;

  constructor(options: ContestCacheOptions = {}) {
    const ttlMs = options.ttlMs ?? CONTEST_CACHE_TTL_MS;
    const maxEntries = options.maxEntries ?? CONTEST_CACHE_MAX_ENTRIES;
    const maxSubmissions = options.maxSubmissions ?? CONTEST_CACHE_MAX_SUBMISSIONS;
    const maxPendingLoads = options.maxPendingLoads ?? CONTEST_CACHE_MAX_PENDING_LOADS;
    const now = options.now ?? Date.now;
    this.handles = new TtlCache<HandleContestData>({
      ttlMs,
      maxEntries,
      maxPendingLoads,
      now,
      maxTotalWeight: maxSubmissions,
      weight: (value) => value.submissions.length,
      purgeExpiredOnLookup: true,
    });
    this.metadata = new TtlCache<ContestMetadataMap>({
      ttlMs,
      maxEntries: 1,
      maxPendingLoads,
      now,
    });
  }

  loadHandle(handle: string, loader: () => Promise<HandleContestData>): Promise<HandleContestData> {
    return this.handles.getOrLoad(handle.trim().toLowerCase(), loader);
  }

  loadMetadata(loader: () => Promise<ContestMetadataMap>): Promise<ContestMetadataMap> {
    return this.metadata.getOrLoad('all', loader);
  }

  getStaleMetadata(): ContestMetadataMap | undefined {
    return this.metadata.getStale('all');
  }
}

class TtlCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly pending = new Map<string, Promise<T>>();
  private readonly maxTotalWeight: number;
  private readonly weight: (value: T) => number;
  private totalWeight = 0;

  constructor(private readonly options: TtlCacheOptions<T>) {
    this.maxTotalWeight = options.maxTotalWeight ?? Number.POSITIVE_INFINITY;
    this.weight = options.weight ?? (() => 1);
  }

  getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
    if (this.options.purgeExpiredOnLookup) this.purgeExpired();
    const cached = this.getFresh(key);
    if (cached !== undefined) return Promise.resolve(cached);

    const existing = this.pending.get(key);
    if (existing) return existing;

    if (this.pending.size >= this.options.maxPendingLoads) {
      return Promise.reject(new HttpError(
        503,
        'CODEFORCES_BUSY',
        'Too many Codeforces histories are loading. Retry shortly.',
      ));
    }

    const promise = loader()
      .then((value) => {
        this.set(key, value);
        return value;
      })
      .finally(() => {
        if (this.pending.get(key) === promise) this.pending.delete(key);
      });
    this.pending.set(key, promise);
    return promise;
  }

  getStale(key: string): T | undefined {
    return this.entries.get(key)?.value;
  }

  private purgeExpired(): void {
    const now = this.options.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.deleteEntry(key);
    }
  }

  private getFresh(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.options.now()) {
      if (this.options.purgeExpiredOnLookup) this.deleteEntry(key);
      return undefined;
    }
    return entry.value;
  }

  private set(key: string, value: T): void {
    this.deleteEntry(key);
    const weight = this.weight(value);
    while (this.entries.size > 0 && (
      this.entries.size >= this.options.maxEntries
      || this.totalWeight + weight > this.maxTotalWeight
    )) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.deleteEntry(oldestKey);
    }
    // Oversized single entries are still cached after evicting all others; the
    // next insert evicts them, keeping memory bounded by one oversized entry.
    this.entries.set(key, {
      value,
      expiresAt: this.options.now() + this.options.ttlMs,
    });
    this.totalWeight += weight;
  }

  private deleteEntry(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.totalWeight -= this.weight(entry.value);
    this.entries.delete(key);
  }
}
