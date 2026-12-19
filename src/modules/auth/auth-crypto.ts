import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { safeEqual } from '../../utils/safe-equal';

export type VerificationPurpose =
  | 'email_verification'
  | 'password_reset'
  | 'email_change'
  | 'two_factor'
  | 'two_factor_setup';

export const TWO_FACTOR_CHALLENGE_LIFETIME_MS = 10 * 60_000;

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

interface TwoFactorChallengePayload {
  userId: string;
  email: string;
  expiresAt: number;
  nonce: string;
  jti: string;
}

export function createTwoFactorChallenge(
  secret: string,
  userId: string,
  email: string,
  expiresAt: Date,
  jti: string,
): string {
  const payload = Buffer.from(JSON.stringify({
    userId,
    email,
    expiresAt: expiresAt.getTime(),
    nonce: randomBytes(24).toString('base64url'),
    jti,
  } satisfies TwoFactorChallengePayload)).toString('base64url');
  const signature = signChallenge(secret, payload);
  return `${payload}.${signature}`;
}

export function verifyTwoFactorChallenge(
  secret: string,
  token: string | undefined,
  now: Date,
): { userId: string; email: string; jti: string } | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!payload || !signature || !safeEqual(signature, signChallenge(secret, payload))) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!isChallengePayload(parsed) || parsed.expiresAt <= now.getTime()) return null;
  return { userId: parsed.userId, email: parsed.email, jti: parsed.jti };
}

function signChallenge(secret: string, payload: string): string {
  return createHmac('sha256', secret)
    .update(`two_factor_challenge:${payload}`)
    .digest('base64url');
}

function isChallengePayload(value: unknown): value is TwoFactorChallengePayload {
  if (typeof value !== 'object' || value === null) return false;
  const payload = value as Record<string, unknown>;
  return typeof payload.userId === 'string'
    && typeof payload.email === 'string'
    && typeof payload.expiresAt === 'number'
    && typeof payload.nonce === 'string'
    && typeof payload.jti === 'string'
    && payload.jti.length > 0;
}
