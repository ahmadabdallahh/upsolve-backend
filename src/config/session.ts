import connectPgSimple from 'connect-pg-simple';
import session from 'express-session';
import type { Pool } from 'pg';
import { isProductionRuntime, type Environment } from './env';
import { AUTHENTICATED_SESSION_MAX_AGE_MS } from '../modules/auth/session-lifetime';

export const SESSION_MAX_AGE_MS = AUTHENTICATED_SESSION_MAX_AGE_MS;

export function isSecureSessionCookie(
  config: Pick<Environment, 'NODE_ENV'>,
  input: Record<string, string | undefined> = process.env,
): boolean {
  return config.NODE_ENV === 'production' || isProductionRuntime(input);
}

export function createSessionMiddleware(pool: Pool, config: Environment) {
  const PostgreSqlStore = connectPgSimple(session);
  const store = new PostgreSqlStore({
    pool,
    tableName: 'session',
    createTableIfMissing: false,
    pruneSessionInterval: 15,
  });

  return session({
    name: 'cfai.sid',
    secret: config.SESSION_SECRET,
    store,
    resave: false,
    saveUninitialized: false,
    // Why: rolling cookies force a session-store write on every response; the
    // cookie and absolute authenticated lifetimes share the same 7-day bound.
    rolling: false,
    cookie: {
      httpOnly: true,
      secure: isSecureSessionCookie(config),
      sameSite: config.SESSION_COOKIE_SAME_SITE,
      maxAge: SESSION_MAX_AGE_MS,
      path: '/',
    },
  });
}
