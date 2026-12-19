import { setTimeout as sleep } from 'node:timers/promises';
import { HttpError } from '../../utils/application-error';

export interface CodeforcesRequestGate {
  wait(signal?: AbortSignal): Promise<void>;
}

export interface IntervalRequestGateOptions {
  maxQueueDepth?: number;
  maxWaitMs?: number;
}

export class IntervalRequestGate implements CodeforcesRequestGate {
  private nextRequestAt = 0;
  private queue: Promise<void> = Promise.resolve();
  private waiting = 0;

  constructor(
    private readonly intervalMs = 2_000,
    private readonly options: IntervalRequestGateOptions = {},
  ) {}

  async wait(signal?: AbortSignal): Promise<void> {
    const maxQueueDepth = this.options.maxQueueDepth;
    if (maxQueueDepth !== undefined && this.waiting >= maxQueueDepth) {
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
    const maxWaitMs = this.options.maxWaitMs;
    const timeout = maxWaitMs === undefined
      ? undefined
      : new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new HttpError(504, 'CODEFORCES_TIMEOUT', 'Codeforces request wait timed out.'));
        }, maxWaitMs);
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
      if (timeout) await Promise.race([execute(), timeout]);
      else await execute();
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
