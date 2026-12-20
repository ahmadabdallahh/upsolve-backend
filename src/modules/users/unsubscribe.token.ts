import { createHmac } from 'node:crypto';
import { safeEqual } from '../../utils/safe-equal';

export const UNSUBSCRIBE_TOKEN_LIFETIME_MS = 90 * 24 * 60 * 60_000;
const PURPOSE = 'weekly_digest_unsubscribe';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createUnsubscribeToken(
  secret: string,
  userId: string,
  now: Date = new Date(),
  lifetimeMs: number = UNSUBSCRIBE_TOKEN_LIFETIME_MS,
): string {
  const payload = Buffer.from(JSON.stringify({
    userId,
    expiresAt: now.getTime() + lifetimeMs,
  })).toString('base64url');
  return `${payload}.${sign(secret, payload)}`;
}

export function verifyUnsubscribeToken(
  secret: string,
  token: string | undefined,
  now: Date = new Date(),
): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!payload || !signature || !safeEqual(signature, sign(secret, payload))) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { userId, expiresAt } = parsed as Record<string, unknown>;
  if (typeof userId !== 'string' || !UUID_PATTERN.test(userId)) return null;
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= now.getTime()) return null;
  return userId;
}

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret)
    .update(`${PURPOSE}:${payload}`)
    .digest('base64url');
}
