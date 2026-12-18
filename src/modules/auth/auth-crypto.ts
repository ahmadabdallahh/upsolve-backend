import { createHmac, randomBytes, randomInt } from 'node:crypto';

export type VerificationPurpose =
  | 'email_verification'
  | 'password_reset'
  | 'email_change'
  | 'two_factor'
  | 'two_factor_setup';

export function generateVerificationCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function generateResetToken(): string {
  return randomBytes(32).toString('base64url');
}

export function createProtectedToken(
  secret: string,
  purpose: VerificationPurpose,
  userId: string,
  token: string,
): string {
  return createHmac('sha256', secret)
    .update(`${purpose}:${userId}:${token}`)
    .digest('hex');
}
