import type { Pool } from 'pg';
import type { Response } from 'express';
import { createSessionTrackingMiddleware } from '../../middlewares/session-tracking.middleware';
import { PostgresSessionRepository } from '../../modules/users/sessions.repository';
import type { SessionTracker } from '../../modules/users/sessions.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';

describe('session tracking middleware', () => {
  it('does not await touch before calling next', () => {
    let resolveTouch!: () => void;
    const touch = jest.fn(() => new Promise<void>((resolve) => { resolveTouch = resolve; }));
    const tracker: SessionTracker = { touch };
    const next = jest.fn();
    const middleware = createSessionTrackingMiddleware(tracker);
    const request = {
      sessionID: 'sid-1',
      session: { userId, authenticatedAt: Date.now() },
      ip: '127.0.0.1',
      get: () => 'jest',
    };

    middleware(request as never, {} as Response, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(touch).toHaveBeenCalledWith('sid-1', userId, expect.any(Object));
    resolveTouch();
  });

  it('swallows asynchronous touch failures', async () => {
    const touch = jest.fn().mockRejectedValue(new Error('database blip'));
    const next = jest.fn();
    const middleware = createSessionTrackingMiddleware({ touch });
    middleware({
      sessionID: 'sid-1',
      session: { userId, authenticatedAt: Date.now() },
      ip: '127.0.0.1',
      get: () => 'jest',
    } as never, {} as Response, next);
    await Promise.resolve();
    await Promise.resolve();
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('PostgresSessionRepository.touch', () => {
  it('only updates last_seen_at when the row is older than five minutes', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    const repository = new PostgresSessionRepository({ query } as unknown as Pool);

    await repository.touch('sid-1', userId, { ip: '127.0.0.1', userAgent: 'jest' });

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("WHERE user_sessions.last_seen_at <= now() - interval '5 minutes'");
    expect(values).toEqual(['sid-1', userId, '127.0.0.1', 'jest']);
  });
});
