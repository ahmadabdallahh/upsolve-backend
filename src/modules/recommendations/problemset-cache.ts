import { HttpError } from '../../utils/application-error';
import type { NormalizedProblem } from '../codeforces/normalizer';

export const PROBLEMSET_CACHE_TTL_MS = 24 * 60 * 60_000;
export const PROBLEMSET_CACHE_TIMEOUT_MS = 30_000;

interface CacheEntry {
  value: NormalizedProblem[];
  expiresAt: number;
}

interface PendingLoad {
  controller: AbortController;
  timer: NodeJS.Timeout;
  promise: Promise<NormalizedProblem[]>;
}

export interface ProblemsetCacheOptions {
  ttlMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

export class ProblemsetCache {
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private entry: CacheEntry | undefined;
  private pending: PendingLoad | undefined;

  constructor(options: ProblemsetCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? PROBLEMSET_CACHE_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? PROBLEMSET_CACHE_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }

  load(
    loader: (signal: AbortSignal) => Promise<NormalizedProblem[]>,
    signal: AbortSignal,
  ): Promise<NormalizedProblem[]> {
    if (signal.aborted) return Promise.reject(abortReason(signal));
    const cached = this.getFresh();
    if (cached) return Promise.resolve(copyProblems(cached));
    if (!this.pending) this.startLoad(loader);
    const shared = this.pending!.promise;
    return raceWithAbort(shared, signal).then(copyProblems);
  }

  private getFresh(): NormalizedProblem[] | undefined {
    if (!this.entry) return undefined;
    if (this.entry.expiresAt <= this.now()) {
      this.entry = undefined;
      return undefined;
    }
    return this.entry.value;
  }

  private startLoad(loader: (signal: AbortSignal) => Promise<NormalizedProblem[]>): void {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = timeoutError();
        controller.abort(error);
        reject(error);
      }, this.timeoutMs);
      timer.unref?.();
    });

    let loaded: Promise<NormalizedProblem[]>;
    try {
      loaded = Promise.resolve(loader(controller.signal));
    } catch (error) {
      loaded = Promise.reject(error);
    }

    const pending = { controller, timer: timer!, promise: undefined! } as PendingLoad;
    pending.promise = Promise.race([loaded, timeout])
      .catch((error: unknown) => {
        if (controller.signal.aborted) throw timeoutError();
        throw error;
      })
      .then((problems) => {
        const value = copyProblems(problems);
        this.entry = { value, expiresAt: this.now() + this.ttlMs };
        return value;
      })
      .finally(() => {
        clearTimeout(pending.timer);
        if (this.pending === pending) this.pending = undefined;
      });
    this.pending = pending;
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => finish(() => reject(abortReason(signal)));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}

function copyProblems(problems: NormalizedProblem[]): NormalizedProblem[] {
  return problems.map((problem) => ({ ...problem, tags: [...problem.tags] }));
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

function timeoutError(): HttpError {
  return new HttpError(504, 'CODEFORCES_TIMEOUT', 'Codeforces problemset load timed out.');
}
