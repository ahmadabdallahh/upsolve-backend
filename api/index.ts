import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import { createRuntimeApp } from '../src/server';
import { pool } from '../src/config/database';
import { mailer, mailFrom } from '../src/config/mailer';
import { runPendingMigrations } from '../src/database/auto-migrate';
import { processMailOutbox } from '../src/modules/mail/outbox-mail.service';
import { logger } from '../src/utils/logger';

const app = createRuntimeApp();
let migrationsPromise: Promise<void> | undefined;

function ensureMigrations(): Promise<void> {
  if (!migrationsPromise) {
    migrationsPromise = runPendingMigrations(pool)
      .then(() => undefined)
      .catch((error: unknown) => {
        migrationsPromise = undefined;
        throw error;
      });
  }
  return migrationsPromise;
}

function processOutbox(): void {
  try {
    waitUntil(processMailOutbox(pool, mailer, mailFrom).catch((error: unknown) => {
      logger.error('mail_outbox.process_failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }));
  } catch {
    // waitUntil is unavailable when invoked outside the Vercel runtime.
  }
}

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  try {
    await ensureMigrations();
  } catch (error) {
    logger.error('database.migrations_failed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    if (!response.headersSent) {
      response.statusCode = 500;
      response.setHeader('Content-Type', 'application/json');
      response.end('{"error":"DATABASE_MIGRATION_FAILED"}');
    } else {
      response.end();
    }
    return;
  }
  processOutbox();
  response.once('finish', processOutbox);
  return app(request as never, response as never);
}
