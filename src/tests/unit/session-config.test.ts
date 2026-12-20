import { SESSION_MAX_AGE_MS } from '../../config/session';
import { AUTHENTICATED_SESSION_MAX_AGE_MS } from '../../modules/auth/session-lifetime';

describe('session lifetime configuration', () => {
  it('aligns the session cookie max-age with the seven-day absolute lifetime', () => {
    expect(SESSION_MAX_AGE_MS).toBe(AUTHENTICATED_SESSION_MAX_AGE_MS);
    expect(SESSION_MAX_AGE_MS).toBe(7 * 24 * 60 * 60 * 1_000);
  });
});
