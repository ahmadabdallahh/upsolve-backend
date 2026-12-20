import { setTimeout as sleep } from 'node:timers/promises';
import { HttpError } from '../../utils/application-error';

export interface CodeforcesRequestGate {
  wait(signal?: AbortSignal): Promise<void>;
}

export interface IntervalRequestGateOptions {
  maxQueueDepth?: number;
  maxWaitMs?: number;
}

export const DEFAULT_MAX_QUEUE_DEPTH = 16;
export const DEFAULT_MAX_WAIT_MS = 30_000;

export class IntervalRequestGate implements CodeforcesRequestGate {
  private nextRequestAt = 0;
  private queue: Promise<void> = Promise.resolve();
  private waiting = 0;
  private readonly maxQueueDepth: number;
  private readonly maxWaitMs: number;

  constructor(
    private readonly intervalMs = 2_000,
    options: IntervalRequestGateOptions = {},
  ) {
    this.maxQueueDepth = options.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH;
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  }

  async wait(signal?: AbortSignal): Promise<void> {
    if (this.waiting >= this.maxQueueDepth) {
      throw new HttpError(503, 'CODEFORCES_BUSY', 'Too many Codeforces requests are queued.');
    }
    this.waiting += 1;
    const previous = this.queue;
    let release = () => {};
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });

    let acquired = false;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new HttpError(504, 'CODEFORCES_TIMEOUT', 'Codeforces request wait timed out.'));
      }, this.maxWaitMs);
      timer.unref?.();
    });
    const execute = async (): Promise<void> => {
      await waitWithAbort(previous, signal);
      acquired = true;
      const delayMs = Math.max(0, this.nextRequestAt - Date.now());
      if (delayMs > 0) await sleep(delayMs, undefined, { signal });
      signal?.throwIfAborted();
      this.nextRequestAt = Date.now() + this.intervalMs;
    };
    try {
      await Promise.race([execute(), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      this.waiting -= 1;
      if (acquired) {
        release();
      } else {
        void previous.then(release, release);
      }
    }
  }
}

function waitWithAbort(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}
