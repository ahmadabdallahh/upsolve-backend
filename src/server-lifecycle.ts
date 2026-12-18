import type { Server } from 'node:http';
import { pool } from './config/database';
import { shutdownSharedRedis } from './config/redis';
import { logger } from './utils/logger';

export function registerServerLifecycle(server: Server): void {
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('server.shutdown_started');
    const forceExit = setTimeout(() => {
      logger.error('server.shutdown_timeout');
      process.exit(1);
    }, 10_000);
    forceExit.unref();

    server.close((error) => {
      if (error) {
        logger.error('server.http_shutdown_failed', { errorName: error.name });
        process.exitCode = 1;
      }
      void Promise.allSettled([pool.end(), shutdownSharedRedis()]).then(([poolResult]) => {
        clearTimeout(forceExit);
        if (poolResult.status === 'rejected') {
          const poolError = poolResult.reason;
          logger.error('server.database_shutdown_failed', {
            errorName: poolError instanceof Error ? poolError.name : 'UnknownError',
          });
          process.exitCode = 1;
        }
        logger.info('server.shutdown_completed');
      });
    });

    logger.info('server.shutdown_signal', { signal });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason: unknown) => {
    process.exitCode = 1;
    logger.error('process.unhandled_rejection', {
      errorName: reason instanceof Error ? reason.name : 'UnknownError',
    });
    shutdown('unhandledRejection');
  });
  process.on('uncaughtException', (error: Error) => {
    process.exitCode = 1;
    logger.error('process.uncaught_exception', { errorName: error.name });
    shutdown('uncaughtException');
  });
}
