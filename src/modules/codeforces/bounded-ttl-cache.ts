import { HttpError } from '../../utils/application-error';

const SHARED_LOAD_TIMEOUT_MS = 75_000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export interface BoundedCacheOptions<T> {
  ttlMs: number;
  maxEntries: number;
  maxPendingLoads: number;
  now: () => number;
  maxTotalWeight?: number;
  weight?: (value: T) => number;
}

export class BoundedTtlCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly pending = new Map<string, Promise<T>>();
  private readonly maxTotalWeight: number;
  private readonly weight: (value: T) => number;
  private totalWeight = 0;

  constructor(private readonly options: BoundedCacheOptions<T>) {
    this.maxTotalWeight = options.maxTotalWeight ?? Number.POSITIVE_INFINITY;
    this.weight = options.weight ?? (() => 1);
  }

  getOrLoad(key: string, loader: (signal: AbortSignal) => Promise<T>): Promise<T> {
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

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error('Codeforces shared load timed out.')),
      SHARED_LOAD_TIMEOUT_MS,
    );
    timer.unref?.();

    const promise = loader(controller.signal)
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          throw new HttpError(504, 'CODEFORCES_TIMEOUT', 'Codeforces history load timed out.');
        }
        throw error;
      })
      .then((value) => {
        this.set(key, value);
        return value;
      })
      .finally(() => {
        clearTimeout(timer);
        if (this.pending.get(key) === promise) this.pending.delete(key);
      });
    this.pending.set(key, promise);
    return promise;
  }

  private getFresh(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.options.now()) return undefined;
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
