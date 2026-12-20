import { HttpError } from '../../utils/application-error';
import { estimateSubmissionBytes } from '../codeforces/codeforces-cache';
import type {
  NormalizedContestMetadata,
  NormalizedIcpcContest,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../codeforces/normalizer';

export const CONTEST_CACHE_TTL_MS = 15 * 60_000;
export const ICPC_CONTEST_CACHE_TTL_MS = 60 * 60_000;
export const CONTEST_CACHE_MAX_ENTRIES = 100;
export const CONTEST_CACHE_MAX_SUBMISSIONS = 200_000;
export const CONTEST_CACHE_MAX_BYTES = 64 * 1024 * 1024;
export const CONTEST_CACHE_MAX_PENDING_LOADS = 4;
export const CONTEST_CACHE_MAX_PENDING_PER_USER = 2;
export const CONTEST_CACHE_FAILURE_BACKOFF_MS = 30_000;
export const CONTEST_CACHE_TIMEOUT_MS = 180_000;

const DEFAULT_IDENTITY = 'shared';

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

interface FailureEntry {
  error: unknown;
  until: number;
}

export interface ContestCacheOptions {
  ttlMs?: number;
  icpcTtlMs?: number;
  maxEntries?: number;
  maxSubmissions?: number;
  maxBytes?: number;
  maxPendingLoads?: number;
  maxPendingPerUser?: number;
  maxQueuedLoads?: number;
  timeoutMs?: number;
  failureBackoffMs?: number;
  now?: () => number;
}

interface TtlCacheOptions<T> {
  ttlMs: number;
  maxEntries: number;
  maxPendingLoads: number;
  maxPendingPerUser: number;
  maxQueuedLoads: number;
  timeoutMs: number;
  failureBackoffMs: number;
  now: () => number;
  maxTotalWeight?: number;
  weight?: (value: T) => number;
  maxTotalBytes?: number;
  byteWeight?: (value: T) => number;
  purgeExpiredOnLookup?: boolean;
}

interface QueueEntry<T> {
  key: string;
  identity: string;
  loader: (signal: AbortSignal) => Promise<T>;
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

export class ContestCache {
  private readonly handles: TtlCache<HandleContestData>;
  private readonly metadata: TtlCache<ContestMetadataMap>;
  private readonly icpcContests: TtlCache<NormalizedIcpcContest[]>;

  constructor(options: ContestCacheOptions = {}) {
    const ttlMs = options.ttlMs ?? CONTEST_CACHE_TTL_MS;
    const maxEntries = options.maxEntries ?? CONTEST_CACHE_MAX_ENTRIES;
    const maxSubmissions = options.maxSubmissions ?? CONTEST_CACHE_MAX_SUBMISSIONS;
    const maxBytes = options.maxBytes ?? CONTEST_CACHE_MAX_BYTES;
    const maxPendingLoads = options.maxPendingLoads ?? CONTEST_CACHE_MAX_PENDING_LOADS;
    const maxPendingPerUser = options.maxPendingPerUser ?? CONTEST_CACHE_MAX_PENDING_PER_USER;
    const maxQueuedLoads = options.maxQueuedLoads ?? Math.max(maxPendingLoads * 4, 8);
    const timeoutMs = options.timeoutMs ?? CONTEST_CACHE_TIMEOUT_MS;
    const failureBackoffMs = options.failureBackoffMs ?? CONTEST_CACHE_FAILURE_BACKOFF_MS;
    const now = options.now ?? Date.now;
    const common = {
      ttlMs,
      maxPendingLoads,
      maxPendingPerUser,
      maxQueuedLoads,
      timeoutMs,
      failureBackoffMs,
      now,
    };
    this.handles = new TtlCache<HandleContestData>({
      ...common,
      maxEntries,
      maxTotalWeight: maxSubmissions,
      weight: (value) => value.submissions.length,
      maxTotalBytes: maxBytes,
      byteWeight: (value) => estimateSubmissionBytes(value.submissions),
      purgeExpiredOnLookup: true,
    });
    this.metadata = new TtlCache<ContestMetadataMap>({
      ...common,
      maxEntries: 1,
    });
    this.icpcContests = new TtlCache<NormalizedIcpcContest[]>({
      ...common,
      ttlMs: options.icpcTtlMs ?? ICPC_CONTEST_CACHE_TTL_MS,
      maxEntries: 1,
      maxPendingLoads: 1,
      maxPendingPerUser: 1,
      maxQueuedLoads: 1,
    });
  }

  loadHandle(
    handle: string,
    loader: (signal: AbortSignal) => Promise<HandleContestData>,
    identity: string = DEFAULT_IDENTITY,
  ): Promise<HandleContestData> {
    return this.handles.getOrLoad(handle.trim().toLowerCase(), loader, identity);
  }

  loadMetadata(loader: (signal: AbortSignal) => Promise<ContestMetadataMap>): Promise<ContestMetadataMap> {
    return this.metadata.getOrLoad('all', loader, DEFAULT_IDENTITY);
  }

  getStaleMetadata(): ContestMetadataMap | undefined {
    return this.metadata.getStale('all');
  }

  loadIcpcContests(
    loader: (signal: AbortSignal) => Promise<NormalizedIcpcContest[]>,
  ): Promise<NormalizedIcpcContest[]> {
    return this.icpcContests.getOrLoad('all', loader, DEFAULT_IDENTITY);
  }
}

class TtlCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly pending = new Map<string, Promise<T>>();
  private readonly pendingIdentities = new Map<string, string>();
  private readonly activeByIdentity = new Map<string, number>();
  private readonly outstandingByIdentity = new Map<string, number>();
  private readonly failures = new Map<string, FailureEntry>();
  private readonly queue: Array<QueueEntry<T>> = [];
  private readonly queuedByKey = new Map<string, QueueEntry<T>>();
  private lastFinishedIdentity: string | undefined;
  private readonly maxTotalWeight: number;
  private readonly weight: (value: T) => number;
  private readonly maxTotalBytes: number;
  private readonly byteWeight: (value: T) => number;
  private totalWeight = 0;
  private totalBytes = 0;

  constructor(private readonly options: TtlCacheOptions<T>) {
    this.maxTotalWeight = options.maxTotalWeight ?? Number.POSITIVE_INFINITY;
    this.weight = options.weight ?? (() => 1);
    this.maxTotalBytes = options.maxTotalBytes ?? Number.POSITIVE_INFINITY;
    this.byteWeight = options.byteWeight ?? (() => 0);
  }

  getOrLoad(
    key: string,
    loader: (signal: AbortSignal) => Promise<T>,
    identity: string = DEFAULT_IDENTITY,
  ): Promise<T> {
    if (this.options.purgeExpiredOnLookup) this.purgeExpired();
    const cached = this.getFresh(key);
    if (cached !== undefined) return Promise.resolve(cached);

    const existing = this.pending.get(key);
    if (existing) return existing;
    const queued = this.queuedByKey.get(key);
    if (queued) return queued.promise;

    const failure = this.getFailure(key);
    if (failure) return Promise.reject(failure.error);

    if (this.outstanding(identity) >= this.options.maxPendingPerUser) {
      return Promise.reject(busyError());
    }

    if (this.pending.size < this.options.maxPendingLoads) {
      this.reserveIdentity(identity);
      return this.startPending(key, identity, loader);
    }

    if (this.queue.length >= this.options.maxQueuedLoads) {
      return Promise.reject(busyError());
    }
    return this.enqueue(key, identity, loader);
  }

  getStale(key: string): T | undefined {
    return this.entries.get(key)?.value;
  }

  private startPending(
    key: string,
    identity: string,
    loader: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.reserveActive(identity);
    const controller = new AbortController();
    const timeoutError = new HttpError(
      504,
      'CODEFORCES_TIMEOUT',
      'Codeforces history load timed out.',
    );
    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort(timeoutError);
        reject(timeoutError);
      }, this.options.timeoutMs);
      timer.unref?.();
    });

    let loaded: Promise<T>;
    try {
      loaded = Promise.resolve(loader(controller.signal));
    } catch (error) {
      loaded = Promise.reject(error);
    }

    let promise: Promise<T>;
    promise = Promise.race([loaded, timeoutPromise])
      .then((value) => {
        this.failures.delete(key);
        this.set(key, value);
        return value;
      })
      .catch((error: unknown) => {
        const failure = controller.signal.aborted ? timeoutError : error;
        this.setFailure(key, failure);
        throw failure;
      })
      .finally(() => {
        if (timer !== undefined) clearTimeout(timer);
        if (this.pending.get(key) === promise) {
          this.pending.delete(key);
          this.pendingIdentities.delete(key);
        }
        this.releaseActive(identity);
        this.releaseIdentity(identity);
        this.lastFinishedIdentity = identity;
        this.drainQueue();
      });
    this.pending.set(key, promise);
    this.pendingIdentities.set(key, identity);
    return promise;
  }

  private enqueue(
    key: string,
    identity: string,
    loader: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.reserveIdentity(identity);
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const entry: QueueEntry<T> = { key, identity, loader, promise, resolve, reject };
    this.queue.push(entry);
    this.queuedByKey.set(key, entry);
    return promise;
  }

  private drainQueue(): void {
    while (this.pending.size < this.options.maxPendingLoads && this.queue.length > 0) {
      const index = this.pickFairQueueIndex();
      const [entry] = this.queue.splice(index, 1);
      if (!entry) break;
      this.queuedByKey.delete(entry.key);
      const failure = this.getFailure(entry.key);
      if (failure) {
        this.releaseIdentity(entry.identity);
        entry.reject(failure.error);
        continue;
      }
      const started = this.startPending(entry.key, entry.identity, entry.loader);
      void started.then(entry.resolve, entry.reject);
    }
  }

  private pickFairQueueIndex(): number {
    let bestIndex = 0;
    let bestActive = Number.POSITIVE_INFINITY;
    let bestSameAsLast = true;
    for (let index = 0; index < this.queue.length; index += 1) {
      const entry = this.queue[index];
      if (!entry) continue;
      const active = this.activeByIdentity.get(entry.identity) ?? 0;
      const sameAsLast = entry.identity === this.lastFinishedIdentity;
      if (active < bestActive || (active === bestActive && bestSameAsLast && !sameAsLast)) {
        bestActive = active;
        bestSameAsLast = sameAsLast;
        bestIndex = index;
      }
    }
    return bestIndex;
  }

  private getFailure(key: string): FailureEntry | undefined {
    const failure = this.failures.get(key);
    if (!failure) return undefined;
    if (failure.until <= this.options.now()) {
      this.failures.delete(key);
      return undefined;
    }
    return failure;
  }

  private setFailure(key: string, error: unknown): void {
    if (this.options.failureBackoffMs <= 0) return;
    this.failures.set(key, {
      error,
      until: this.options.now() + this.options.failureBackoffMs,
    });
  }

  private reserveIdentity(identity: string): void {
    this.outstandingByIdentity.set(identity, this.outstanding(identity) + 1);
  }

  private releaseIdentity(identity: string): void {
    const next = this.outstanding(identity) - 1;
    if (next <= 0) this.outstandingByIdentity.delete(identity);
    else this.outstandingByIdentity.set(identity, next);
  }

  private outstanding(identity: string): number {
    return this.outstandingByIdentity.get(identity) ?? 0;
  }

  private reserveActive(identity: string): void {
    this.activeByIdentity.set(identity, (this.activeByIdentity.get(identity) ?? 0) + 1);
  }

  private releaseActive(identity: string): void {
    const next = (this.activeByIdentity.get(identity) ?? 1) - 1;
    if (next <= 0) this.activeByIdentity.delete(identity);
    else this.activeByIdentity.set(identity, next);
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
    const bytes = this.byteWeight(value);
    while (this.entries.size > 0 && (
      this.entries.size >= this.options.maxEntries
      || this.totalWeight + weight > this.maxTotalWeight
      || this.totalBytes + bytes > this.maxTotalBytes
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
    this.totalBytes += bytes;
  }

  private deleteEntry(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.totalWeight -= this.weight(entry.value);
    this.totalBytes -= this.byteWeight(entry.value);
    this.entries.delete(key);
  }
}

function busyError(): HttpError {
  return new HttpError(
    503,
    'CODEFORCES_BUSY',
    'Too many Codeforces histories are loading. Retry shortly.',
  );
}
