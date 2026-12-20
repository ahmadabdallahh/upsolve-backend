import {
  DEFAULT_MAX_QUEUE_DEPTH,
  DEFAULT_MAX_WAIT_MS,
  IntervalRequestGate,
} from '../../modules/codeforces/request-gate';

describe('IntervalRequestGate', () => {
  it('rejects immediately when aborted while waiting for the previous holder', async () => {
    const gate = new IntervalRequestGate(60_000);
    const first = gate.wait();
    const controller = new AbortController();
    const second = gate.wait(controller.signal);

    controller.abort(new Error('client disconnected'));

    await expect(second).rejects.toThrow('client disconnected');
    await first;
  });

  it('rejects new waiters when the queue depth cap is reached', async () => {
    const gate = new IntervalRequestGate(50, { maxQueueDepth: 1 });
    const firstController = new AbortController();
    const first = gate.wait(firstController.signal);
    const second = gate.wait();
    firstController.abort(new Error('done'));
    await expect(second).rejects.toMatchObject({
      status: 503,
      code: 'CODEFORCES_BUSY',
    });
    await expect(first).rejects.toThrow('done');
  });

  it('rejects a waiter that exceeds the total wait deadline', async () => {
    const gate = new IntervalRequestGate(60_000, { maxWaitMs: 20 });
    const first = gate.wait();
    const controller = new AbortController();
    await expect(gate.wait(controller.signal)).rejects.toMatchObject({
      status: 504,
      code: 'CODEFORCES_TIMEOUT',
    });
    controller.abort(new Error('cleanup'));
    await expect(first).resolves.toBeUndefined();
  });

  it('bounds queue depth and wait time by default', async () => {
    const gate = new IntervalRequestGate(10_000);
    expect((gate as unknown as { maxWaitMs: number }).maxWaitMs).toBe(DEFAULT_MAX_WAIT_MS);
    const controller = new AbortController();
    const queued = Array.from(
      { length: DEFAULT_MAX_QUEUE_DEPTH },
      () => gate.wait(controller.signal),
    );
    await expect(gate.wait(controller.signal)).rejects.toMatchObject({
      status: 503,
      code: 'CODEFORCES_BUSY',
    });
    controller.abort(new Error('cleanup'));
    await Promise.allSettled(queued);
  });

  it('keeps interval spacing when a queued waiter aborts while the active waiter waits', async () => {
    const intervalMs = 120;
    const gate = new IntervalRequestGate(intervalMs);
    await gate.wait();
    const first = gate.wait();
    const controller = new AbortController();
    const second = gate.wait(controller.signal);

    controller.abort(new Error('client disconnected'));
    await expect(second).rejects.toThrow('client disconnected');

    const third = gate.wait();
    await first;
    const firstFinishedAt = Date.now();
    await third;

    expect(Date.now() - firstFinishedAt).toBeGreaterThanOrEqual(intervalMs / 2);
  });
});
