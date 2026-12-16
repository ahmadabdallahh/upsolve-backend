import {
  emailVerificationSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
} from '../../modules/auth/auth.validation';
import { updateProfileSchema } from '../../modules/users/users.validation';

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
});
