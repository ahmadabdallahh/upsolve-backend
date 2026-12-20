import { SESSION_MAX_AGE_MS, isSecureSessionCookie } from '../../config/session';
import { AUTHENTICATED_SESSION_MAX_AGE_MS } from '../../modules/auth/session-lifetime';

describe('session lifetime configuration', () => {
  it('aligns the session cookie max-age with the seven-day absolute lifetime', () => {
    expect(SESSION_MAX_AGE_MS).toBe(AUTHENTICATED_SESSION_MAX_AGE_MS);
    expect(SESSION_MAX_AGE_MS).toBe(7 * 24 * 60 * 60 * 1_000);
  });

  it('sets secure cookies for Vercel production even when NODE_ENV=development', () => {
    expect(isSecureSessionCookie({ NODE_ENV: 'development' }, { NODE_ENV: 'development' })).toBe(false);
    expect(isSecureSessionCookie(
      { NODE_ENV: 'development' },
      { NODE_ENV: 'development', VERCEL_ENV: 'production' },
    )).toBe(true);
    expect(isSecureSessionCookie(
      { NODE_ENV: 'development' },
      { NODE_ENV: 'development', VERCEL: '1' },
    )).toBe(true);
    expect(isSecureSessionCookie({ NODE_ENV: 'test' }, { NODE_ENV: 'test', VERCEL: '1' })).toBe(false);
  });
});
