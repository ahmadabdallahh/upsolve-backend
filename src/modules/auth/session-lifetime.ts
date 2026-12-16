export const AUTHENTICATED_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function isAuthenticatedSessionCurrent(
  authenticatedAt: unknown,
  now = Date.now(),
): authenticatedAt is number {
  return typeof authenticatedAt === 'number'
    && Number.isSafeInteger(authenticatedAt)
    && authenticatedAt <= now
    && now - authenticatedAt < AUTHENTICATED_SESSION_MAX_AGE_MS;
}
