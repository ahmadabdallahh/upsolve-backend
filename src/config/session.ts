import connectPgSimple from 'connect-pg-simple';
import session from 'express-session';
import type { Pool } from 'pg';
import type { Environment } from './env';

const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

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
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: config.NODE_ENV === 'production',
      sameSite: config.SESSION_COOKIE_SAME_SITE,
      maxAge: SESSION_MAX_AGE_MS,
      path: '/',
    },
  });
}
