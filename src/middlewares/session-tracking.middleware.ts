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
    void tracker.touch(request.sessionID, userId, requestAuditContext(request)).catch((error: unknown) => {
      logger.error('session.tracking_failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    });
    next();
  };
}
