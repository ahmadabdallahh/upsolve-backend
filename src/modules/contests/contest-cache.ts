import type {
  NormalizedContestMetadata,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../codeforces/normalizer';

export const CONTEST_CACHE_TTL_MS = 15 * 60_000;
export const CONTEST_CACHE_MAX_ENTRIES = 100;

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
  now?: () => number;
}

export class ContestCache {
  private readonly handles: TtlCache<HandleContestData>;
  private readonly metadata: TtlCache<ContestMetadataMap>;

  constructor(options: ContestCacheOptions = {}) {
    const ttlMs = options.ttlMs ?? CONTEST_CACHE_TTL_MS;
    const maxEntries = options.maxEntries ?? CONTEST_CACHE_MAX_ENTRIES;
    const now = options.now ?? Date.now;
    this.handles = new TtlCache<HandleContestData>(ttlMs, maxEntries, now);
    this.metadata = new TtlCache<ContestMetadataMap>(ttlMs, 1, now);
  }

  loadHandle(handle: string, loader: () => Promise<HandleContestData>): Promise<HandleContestData> {
    return this.handles.getOrLoad(handle.trim().toLowerCase(), loader);
  }

  loadMetadata(loader: () => Promise<ContestMetadataMap>): Promise<ContestMetadataMap> {
    return this.metadata.getOrLoad('all', loader);
  }
}

class TtlCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly pending = new Map<string, Promise<T>>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly now: () => number,
  ) {}

  getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
    const cached = this.get(key);
    if (cached !== undefined) return Promise.resolve(cached);

    const existing = this.pending.get(key);
    if (existing) return existing;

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

  private get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  private set(key: string, value: T): void {
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
  }
}
