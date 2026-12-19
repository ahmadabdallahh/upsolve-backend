import type { RequestHandler } from 'express';
import { isAuthenticatedSessionCurrent } from '../modules/auth/session-lifetime';
import type { SessionTracker } from '../modules/users/sessions.types';
import { logger } from '../utils/logger';
import { requestAuditContext } from '../utils/request-context';

export function createSessionTrackingMiddleware(tracker?: SessionTracker): RequestHandler {
  return (request, _response, next) => {
    if (!tracker) {
      next();
      return;
    }
    const userId = request.session?.userId;
    if (!userId || !isAuthenticatedSessionCurrent(request.session.authenticatedAt)) {
      next();
      return;
    }
    // Tracking is best-effort and must not block request handling.
    try {
      void Promise.resolve(
        tracker.touch(request.sessionID, userId, requestAuditContext(request)),
      ).catch(logTouchFailure);
    } catch (error: unknown) {
      logTouchFailure(error);
    }
    next();
  };
}

function logTouchFailure(error: unknown): void {
  logger.error('session.tracking_failed', {
    errorName: error instanceof Error ? error.name : 'UnknownError',
  });
}
