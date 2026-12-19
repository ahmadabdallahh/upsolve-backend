import { ANALYSIS_RECOVERY_CONCURRENCY, runBounded } from '../../modules/analysis/analysis.recovery';

describe('runBounded', () => {
  it('caps recovery concurrency at four and completes every item', async () => {
    let active = 0;
    let peak = 0;
    const processed: number[] = [];
    const items = Array.from({ length: 10 }, (_, index) => index);

    await runBounded(items, ANALYSIS_RECOVERY_CONCURRENCY, async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      processed.push(item);
      active -= 1;
    });

    expect(ANALYSIS_RECOVERY_CONCURRENCY).toBe(4);
    expect(peak).toBeLessThanOrEqual(4);
    expect(processed.sort((left, right) => left - right)).toEqual(items);
  });

  it('handles empty input and smaller batches', async () => {
    const worker = jest.fn().mockResolvedValue(undefined);
    await runBounded([], 4, worker);
    expect(worker).not.toHaveBeenCalled();
    await runBounded(['a', 'b'], 4, worker);
    expect(worker).toHaveBeenCalledTimes(2);
  });
});
