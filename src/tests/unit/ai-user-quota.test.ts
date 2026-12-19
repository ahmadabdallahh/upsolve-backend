import type { Pool } from 'pg';
import {
  PostgresUserAiQuota,
  resolvePerUserDailyBudget,
  userScopedBudget,
} from '../../modules/ai/ai-user-quota';

describe('AI user daily quota', () => {
  it('derives a per-user cap capped by the global budget', () => {
    expect(resolvePerUserDailyBudget(1000, undefined)).toBe(50);
    expect(resolvePerUserDailyBudget(20, undefined)).toBe(20);
    expect(resolvePerUserDailyBudget(1000, '10')).toBe(10);
    expect(resolvePerUserDailyBudget(5, '10')).toBe(5);
    expect(resolvePerUserDailyBudget(1000, 'bogus')).toBe(50);
  });

  it('increments per-user usage atomically only below the limit', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ requests: 1 }] })
      .mockResolvedValueOnce({ rows: [] });
    const quota = new PostgresUserAiQuota(
      { query } as unknown as Pool,
      2,
      () => new Date('2026-01-03T10:00:00.000Z'),
    );

    await expect(quota.consume('user-1')).resolves.toBe(true);
    await expect(quota.consume('user-1')).resolves.toBe(false);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT (user_id, day) DO UPDATE'),
      ['user-1', '2026-01-03', 2],
    );
    expect(query.mock.calls[0]?.[0]).toContain('WHERE gemini_user_daily_usage.requests < $3');
  });

  it('reports remaining quota and reset time', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ requests: 3 }] });
    const quota = new PostgresUserAiQuota(
      { query } as unknown as Pool,
      10,
      () => new Date('2026-01-03T10:00:00.000Z'),
    );

    await expect(quota.getUsage('user-1')).resolves.toEqual({
      day: '2026-01-03',
      limit: 10,
      used: 3,
      remaining: 7,
      resetAt: '2026-01-04T00:00:00.000Z',
      appliesTo: 'server_gemini',
      byokBypassesQuota: true,
      byokEndpoint: '/api/v1/ai/keys/:provider',
    });
  });

  it('throws AI_USER_BUDGET_EXCEEDED with quota details before touching global budget', async () => {
    const globalConsume = jest.fn().mockResolvedValue(true);
    const quota = {
      consume: jest.fn().mockResolvedValue(false),
      getUsage: jest.fn().mockResolvedValue({
        day: '2026-01-03',
        limit: 2,
        used: 2,
        remaining: 0,
        resetAt: '2026-01-04T00:00:00.000Z',
        appliesTo: 'server_gemini',
        byokBypassesQuota: true,
        byokEndpoint: '/api/v1/ai/keys/:provider',
      }),
    };
    const budget = userScopedBudget('user-1', { consume: globalConsume }, quota);

    await expect(budget.consume()).rejects.toMatchObject({
      code: 'AI_USER_BUDGET_EXCEEDED',
      status: 429,
      retryable: false,
      details: {
        limit: 2,
        used: 2,
        remaining: 0,
        resetAt: '2026-01-04T00:00:00.000Z',
        byokEndpoint: '/api/v1/ai/keys/:provider',
      },
    });
    expect(globalConsume).not.toHaveBeenCalled();
  });

  it('delegates to the global budget after consuming user quota', async () => {
    const globalConsume = jest.fn().mockResolvedValue(true);
    const quota = {
      consume: jest.fn().mockResolvedValue(true),
      getUsage: jest.fn(),
    };
    const budget = userScopedBudget('user-1', { consume: globalConsume }, quota);

    await expect(budget.consume()).resolves.toBe(true);
    expect(quota.consume).toHaveBeenCalledWith('user-1');
    expect(globalConsume).toHaveBeenCalled();
  });
});
