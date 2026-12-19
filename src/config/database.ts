import { Pool } from 'pg';
import { env } from './env';
import { logger } from '../utils/logger';

export const DATABASE_STATEMENT_TIMEOUT_MS = 30_000;
export const DATABASE_LOCK_TIMEOUT_MS = 10_000;

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: DATABASE_STATEMENT_TIMEOUT_MS,
  lock_timeout: DATABASE_LOCK_TIMEOUT_MS,
  idle_in_transaction_session_timeout: 60_000,
});

pool.on('error', () => {
  logger.error('database.idle_client_error');
});
