import {
  emailVerificationSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  twoFactorLoginSchema,
  twoFactorResendSchema,
} from '../../modules/auth/auth.validation';
import { updateProfileSchema } from '../../modules/users/users.validation';
import { twoFactorConfirmSchema, twoFactorReauthSchema } from '../../modules/users/account.validation';

describe('authentication request schemas', () => {
  it('normalizes signup identities and enforces password UTF-8 byte limits', () => {
    expect(signupSchema.parse({
      username: ' Coder_17 ',
      email: ' Coder@Example.com ',
      password: 'a secure passphrase',
    })).toEqual({
      username: 'coder_17',
      email: 'coder@example.com',
      password: 'a secure passphrase',
    });

    expect(() => signupSchema.parse({
      username: 'coder',
      email: 'coder@example.com',
      password: 'é'.repeat(37),
    })).toThrow();
  });

  it('accepts only six decimal verification digits', () => {
    expect(emailVerificationSchema.safeParse({
      email: 'coder@example.com',
      code: '038451',
    }).success).toBe(true);
    expect(emailVerificationSchema.safeParse({
      email: 'coder@example.com',
      code: '38451x',
    }).success).toBe(false);
  });

  it('normalizes recovery and login identifiers while rejecting unknown keys', () => {
    expect(loginSchema.parse({
      identifier: ' CODER@EXAMPLE.COM ',
      password: 'correct horse battery',
    }).identifier).toBe('coder@example.com');
    expect(forgotPasswordSchema.parse({ email: ' Coder@Example.com ' }).email)
      .toBe('coder@example.com');
    expect(() => forgotPasswordSchema.parse({
      email: 'coder@example.com',
      userId: 'untrusted',
    })).toThrow();
  });

  it('rejects login passwords that exceed bcrypt’s 72-byte limit', () => {
    const password = 'é'.repeat(36);
    expect(Buffer.byteLength(password, 'utf8')).toBe(72);
    expect(loginSchema.safeParse({ identifier: 'coder_17', password }).success).toBe(true);
    expect(loginSchema.safeParse({
      identifier: 'coder_17',
      password: `${password}x`,
    }).success).toBe(false);
  });

  it('requires a valid reset token and validates profile usernames', () => {
    expect(resetPasswordSchema.safeParse({
      email: 'coder@example.com',
      token: 'A'.repeat(43),
      newPassword: 'a different secure passphrase',
    }).success).toBe(true);
    expect(updateProfileSchema.safeParse({ username: 'valid_name' }).success).toBe(true);
    expect(updateProfileSchema.safeParse({ username: 'Invalid Name' }).success).toBe(false);
  });

  it('rejects bidi/control text and unsafe profile links while normalizing safe URLs', () => {
    expect(updateProfileSchema.safeParse({ displayName: 'Bad\u202Ename' }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ bio: 'line\u0007break' }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ displayName: 'Arabic نص' }).success).toBe(true);

    const normalized = updateProfileSchema.parse({
      links: { website: ' HTTP://Example.COM/profile ', github: 'https://github.com/coder' },
    });
    expect(normalized.links).toEqual({
      website: 'http://example.com/profile',
      github: 'https://github.com/coder',
    });
    for (const link of [
      'https://user:pass@example.com/profile',
      'http://localhost:3000',
      'http://127.0.0.1/avatar',
      'http://10.0.0.5/',
      'http://169.254.169.254/latest',
      'http://192.168.1.10/',
      'http://[::1]/',
      'http://[fe80::1]/',
      'https://[fc00::1]/',
    ]) {
      expect(updateProfileSchema.safeParse({ links: { website: link } }).success).toBe(false);
    }
  });

  it('validates strict two-factor bodies', () => {
    expect(twoFactorLoginSchema.safeParse({
      email: ' Coder@Example.com ',
      code: '012345',
      challengeToken: 'signed.challenge',
    }).success).toBe(true);
    expect(twoFactorLoginSchema.safeParse({ email: 'coder@example.com', code: '12345', challengeToken: 'signed.challenge' }).success).toBe(false);
    expect(twoFactorLoginSchema.safeParse({ email: 'coder@example.com', code: '012345' }).success).toBe(false);
    expect(twoFactorLoginSchema.safeParse({
      email: 'coder@example.com', code: '012345', challengeToken: 'signed.challenge', extra: true,
    }).success).toBe(false);
    expect(twoFactorResendSchema.safeParse({ email: 'coder@example.com', challengeToken: 'signed.challenge' }).success).toBe(true);
    expect(twoFactorResendSchema.safeParse({ email: 'coder@example.com' }).success).toBe(false);
    expect(twoFactorResendSchema.safeParse({ email: 'coder@example.com', challengeToken: '' }).success).toBe(false);
    expect(twoFactorResendSchema.safeParse({ email: 'coder@example.com', challengeToken: 'signed.challenge', extra: true }).success).toBe(false);
    expect(twoFactorReauthSchema.parse({ password: 'current password' })).toEqual({ password: 'current password' });
    expect(twoFactorReauthSchema.safeParse({ extra: true }).success).toBe(false);
    expect(twoFactorConfirmSchema.safeParse({ code: '012345' }).success).toBe(true);
  });
});
