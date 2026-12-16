import { IntervalRequestGate } from '../../modules/codeforces/request-gate';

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
