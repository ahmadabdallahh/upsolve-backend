import type { GoogleSessionState } from '../modules/auth/google-oauth.types';
import type { SessionCookieConfig } from '../middlewares/authenticate.middleware';

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      auth?: {
        userId: string;
      };
    }

    interface Locals {
      validatedQuery?: unknown;
      validatedParams?: unknown;
      sessionCookie?: SessionCookieConfig;
    }
  }
}

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    authenticatedAt?: number;
    csrfToken?: string;
    oauthState?: GoogleSessionState;
  }
}

export {};
