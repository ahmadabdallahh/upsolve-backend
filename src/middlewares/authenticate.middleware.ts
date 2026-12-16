import type { RequestHandler } from 'express';
import { AuthenticationError } from '../utils/application-error';
import { isAuthenticatedSessionCurrent } from '../modules/auth/session-lifetime';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface SessionCookieConfig {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'lax' | 'none';
  path: string;
}

export const DEFAULT_SESSION_COOKIE: SessionCookieConfig = {
  httpOnly: true,
  secure: false,
  sameSite: 'lax',
  path: '/',
};

export const authenticate: RequestHandler = (req, res, next) => {
  const userId = req.session.userId;

  if (!userId || !UUID_PATTERN.test(userId)) {
    next(new AuthenticationError());
    return;
  }

  if (!isAuthenticatedSessionCurrent(req.session.authenticatedAt)) {
    req.session.destroy((error) => {
      res.clearCookie('cfai.sid', req.app.locals.sessionCookie ?? DEFAULT_SESSION_COOKIE);
      next(error ?? new AuthenticationError());
    });
    return;
  }

  req.auth = { userId };
  next();
};
