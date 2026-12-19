import {
  createProtectedToken,
  createTwoFactorChallenge,
  generateResetToken,
  generateVerificationCode,
  verifyTwoFactorChallenge,
} from '../../modules/auth/auth-crypto';

const SECRET = 'a-test-hmac-secret-that-is-long-enough-123';

describe('authentication token generation', () => {
  it('creates six-digit verification codes and 32-byte base64url reset tokens', () => {
    expect(generateVerificationCode()).toMatch(/^\d{6}$/);
    expect(generateResetToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('protects tokens with purpose- and account-bound HMAC digests', () => {
    const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
    const verification = createProtectedToken(SECRET, 'email_verification', userId, '012345');

    expect(verification).toMatch(/^[a-f0-9]{64}$/);
    expect(createProtectedToken(SECRET, 'email_verification', userId, '012345'))
      .toBe(verification);
    expect(createProtectedToken(SECRET, 'password_reset', userId, '012345'))
      .not.toBe(verification);
    expect(createProtectedToken(SECRET, 'email_verification', 'a82e26a7-632a-4627-b508-e1d508adcd53', '012345'))
      .not.toBe(verification);
  });

  it('binds two-factor challenges to account, expiry, jti, and signature', () => {
    const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
    const jti = 'd1d2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
    const expiresAt = new Date(Date.now() + 60_000);
    const token = createTwoFactorChallenge(SECRET, userId, 'coder@example.com', expiresAt, jti);

    expect(verifyTwoFactorChallenge(SECRET, token, new Date()))
      .toEqual({ userId, email: 'coder@example.com', jti });
    expect(verifyTwoFactorChallenge(SECRET, `${token}x`, new Date())).toBeNull();
    expect(verifyTwoFactorChallenge(SECRET, token, new Date(expiresAt.getTime() + 1))).toBeNull();
    expect(verifyTwoFactorChallenge('other-secret-long-enough-1234567890', token, new Date())).toBeNull();
    expect(verifyTwoFactorChallenge(SECRET, undefined, new Date())).toBeNull();
  });
});
