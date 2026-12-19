import { HttpError } from '../../utils/application-error';
import type { NormalizedProblem } from '../codeforces/normalizer';

export const PROBLEMSET_CACHE_TTL_MS = 24 * 60 * 60_000;
export const PROBLEMSET_CACHE_TIMEOUT_MS = 30_000;
export const PROBLEMSET_CACHE_FAILURE_BACKOFF_MS = 60_000;
export const PROBLEMSET_CACHE_MAX_PROBLEMS = 20_000;
export const PROBLEMSET_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const PROBLEM_BASE_BYTES = 200;

export function estimateProblemBytes(problem: NormalizedProblem): number {
  let bytes = PROBLEM_BASE_BYTES + problem.title.length
    + problem.index.length + problem.identity.length;
  for (const tag of problem.tags) bytes += tag.length;
  return bytes;
}

interface CacheEntry {
  value: NormalizedProblem[];
  expiresAt: number;
}

interface FailureEntry {
  error: unknown;
  until: number;
}

export interface ProblemsetCacheOptions {
  ttlMs?: number;
  timeoutMs?: number;
  failureBackoffMs?: number;
  maxProblems?: number;
  maxBytes?: number;
  now?: () => number;
}

export class ProblemsetCache {
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly failureBackoffMs: number;
  private readonly maxProblems: number;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private entry: CacheEntry | undefined;
  private pending: Promise<NormalizedProblem[]> | undefined;
  private failure: FailureEntry | undefined;

  constructor(options: ProblemsetCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? PROBLEMSET_CACHE_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? PROBLEMSET_CACHE_TIMEOUT_MS;
    this.failureBackoffMs = options.failureBackoffMs ?? PROBLEMSET_CACHE_FAILURE_BACKOFF_MS;
    this.maxProblems = options.maxProblems ?? PROBLEMSET_CACHE_MAX_PROBLEMS;
    this.maxBytes = options.maxBytes ?? PROBLEMSET_CACHE_MAX_BYTES;
    this.now = options.now ?? Date.now;
  }

  load(
    loader: (signal: AbortSignal) => Promise<NormalizedProblem[]>,
    signal: AbortSignal,
  ): Promise<NormalizedProblem[]> {
    if (signal.aborted) return Promise.reject(abortReason(signal));
    const cached = this.getFresh();
    if (cached) return Promise.resolve(copyProblems(cached));
    const failure = this.getFailure();
    if (failure) return Promise.reject(failure.error);
    const shared = this.pending ?? this.startLoad(loader);
    this.pending = shared;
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

  private getFailure(): FailureEntry | undefined {
    if (!this.failure) return undefined;
    if (this.failure.until <= this.now()) {
      this.failure = undefined;
      return undefined;
    }
    return this.failure;
  }

  private startLoad(loader: (signal: AbortSignal) => Promise<NormalizedProblem[]>): Promise<NormalizedProblem[]> {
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

    return Promise.race([loaded, timeout])
      .then((problems) => {
        const valid = cleanProblems(problems);
        if (valid.length === 0) throw emptyProblemsetError();
        // Cache takes ownership of the loader result, caps it to the configured
        // bounds, freezes it, and returns mutable copies to each caller.
        const bounded = freezeProblems(boundProblems(valid, this.maxProblems, this.maxBytes));
        this.entry = { value: bounded, expiresAt: this.now() + this.ttlMs };
        this.failure = undefined;
        return bounded;
      })
      .catch((error: unknown) => {
        const failure = controller.signal.aborted ? timeoutError() : error;
        this.failure = this.failureBackoffMs > 0
          ? { error: failure, until: this.now() + this.failureBackoffMs }
          : undefined;
        throw failure;
      })
      .finally(() => {
        if (timer !== undefined) clearTimeout(timer);
        this.pending = undefined;
      });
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

function cleanProblems(problems: NormalizedProblem[]): NormalizedProblem[] {
  if (!Array.isArray(problems)) return [];
  return problems.filter((problem) => (
    typeof problem === 'object'
    && problem !== null
    && typeof problem.identity === 'string'
    && problem.identity.length > 0
    && typeof problem.title === 'string'
    && Array.isArray(problem.tags)
  ));
}

function emptyProblemsetError(): HttpError {
  return new HttpError(502, 'CODEFORCES_INVALID_RESPONSE', 'Codeforces problemset response was empty.');
}

function boundProblems(
  problems: NormalizedProblem[],
  maxProblems: number,
  maxBytes: number,
): NormalizedProblem[] {
  const bounded: NormalizedProblem[] = [];
  let bytes = 0;
  for (const problem of problems) {
    if (bounded.length >= maxProblems) break;
    const size = estimateProblemBytes(problem);
    if (bytes + size > maxBytes) break;
    bounded.push(problem);
    bytes += size;
  }
  return bounded;
}

function freezeProblems(problems: NormalizedProblem[]): NormalizedProblem[] {
  for (const problem of problems) {
    Object.freeze(problem.tags);
    Object.freeze(problem);
  }
  return Object.freeze(problems) as unknown as NormalizedProblem[];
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
