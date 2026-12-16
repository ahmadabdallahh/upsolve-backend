import { setTimeout as sleep } from 'node:timers/promises';

export interface CodeforcesRequestGate {
  wait(signal?: AbortSignal): Promise<void>;
}

export class IntervalRequestGate implements CodeforcesRequestGate {
  private nextRequestAt = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly intervalMs = 2_000) {}

  async wait(signal?: AbortSignal): Promise<void> {
    const previous = this.queue;
    let release = () => {};
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });

    let acquired = false;
    try {
      await waitWithAbort(previous, signal);
      acquired = true;
      const delayMs = Math.max(0, this.nextRequestAt - Date.now());
      if (delayMs > 0) await sleep(delayMs, undefined, { signal });
      signal?.throwIfAborted();
      this.nextRequestAt = Date.now() + this.intervalMs;
    } finally {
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
