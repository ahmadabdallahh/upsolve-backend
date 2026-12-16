import { createApp } from './app';
import { env } from './config/env';
import { pool } from './config/database';
import { createSessionMiddleware } from './config/session';
import { logger } from './utils/logger';
import { registerServerLifecycle } from './server-lifecycle';

async function start(): Promise<void> {
  await pool.query('SELECT 1');
  const app = createApp({
    frontendUrl: env.FRONTEND_URL,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    sessionMiddleware: createSessionMiddleware(pool, env),
  });
  const server = app.listen(env.PORT, () => logger.info('server.started', { port: env.PORT }));
  registerServerLifecycle(server);
}

void start().catch(async (error: unknown) => {
  logger.error('server.startup_failed', {
    errorName: error instanceof Error ? error.name : 'UnknownError',
  });
  await pool.end().catch(() => logger.error('database.shutdown_failed'));
  process.exitCode = 1;
});
