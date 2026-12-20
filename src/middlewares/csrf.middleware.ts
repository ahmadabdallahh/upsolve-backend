import { randomBytes } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { isAuthenticatedSessionCurrent } from '../modules/auth/session-lifetime';
import { HttpError } from '../utils/http-error';
import { safeEqual } from '../utils/safe-equal';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function createCsrfTokenHandler(frontendOrigins: string | readonly string[]): RequestHandler {
  const allowedOrigins = normalizeOrigins(frontendOrigins);
  return (request, response, next) => {
    if (!isAllowedOrigin(request, allowedOrigins, true)) {
      next(csrfError());
      return;
    }

    const token = request.session.csrfToken ?? randomBytes(32).toString('base64url');
    request.session.csrfToken = token;
    request.session.save((error) => {
      if (error) {
        next(error);
        return;
      }
      response.setHeader('Cache-Control', 'no-store, private');
      response.status(200).json({ data: { csrfToken: token } });
    });
  };
}

export function createCsrfProtection(frontendOrigins: string | readonly string[]): RequestHandler {
  const allowedOrigins = normalizeOrigins(frontendOrigins);
  return (request, _response, next) => {
    if (SAFE_METHODS.has(request.method)) {
      next();
      return;
    }

    if (request.path === '/auth/logout'
      && (!request.session.userId || !isAuthenticatedSessionCurrent(request.session.authenticatedAt))) {
      next();
      return;
    }

    // Mail clients (RFC 8058 one-click) POST without an Origin header or session/CSRF token.
    if (request.path === '/preferences/unsubscribe/one-click') {
      next();
      return;
    }

    if (!isAllowedOrigin(request, allowedOrigins, false)
      || !safeEqual(request.session.csrfToken, request.get('X-CSRF-Token'))) {
      next(csrfError());
      return;
    }
    next();
  };
}

function normalizeOrigins(origins: string | readonly string[]): readonly string[] {
  return typeof origins === 'string' ? [origins] : origins;
}

function isAllowedOrigin(request: Request, allowedOrigins: readonly string[], allowMissing: boolean): boolean {
  const origin = request.get('Origin');
  return (origin === undefined && allowMissing)
    || (origin !== undefined && allowedOrigins.includes(origin));
}

function csrfError(): HttpError {
  return new HttpError(403, 'CSRF_INVALID', 'The request could not be verified.');
}
