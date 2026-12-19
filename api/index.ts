import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import {
  CORS_ALLOWED_HEADERS,
  CORS_EXPOSED_HEADERS,
  CORS_METHODS,
} from '../src/app';
import { createRuntimeApp, recoverStaleAnalyses } from '../src/server';
import { pool } from '../src/config/database';
import { mailer, mailFrom } from '../src/config/mailer';
import { runPendingMigrations } from '../src/database/auto-migrate';
import { processMailOutbox } from '../src/modules/mail/outbox-mail.service';
import { cleanupIfDue } from '../src/modules/ops/cleanup';
import { logger } from '../src/utils/logger';

const app = createRuntimeApp();
let migrationsPromise: Promise<void> | undefined;
let staleRecoveryStarted = false;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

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

function scheduleBackground(task: Promise<void>): void {
  try {
    waitUntil(task);
  } catch {
    // waitUntil is unavailable when invoked outside the Vercel runtime.
  }
}

function processOutbox(): void {
  scheduleBackground(processMailOutbox(pool, mailer, mailFrom).then(
    () => undefined,
    (error: unknown) => {
      logger.error('mail_outbox.process_failed', { errorName: errorName(error) });
    },
  ));
}

function processCleanup(): void {
  scheduleBackground(cleanupIfDue(pool).then(
    (counts) => {
      if (!counts) return;
      const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
      if (total > 0) logger.info('ops.cleanup_completed', { count: total });
    },
    (error: unknown) => {
      logger.error('ops.cleanup_failed', { errorName: errorName(error) });
    },
  ));
}

function processStaleAnalyses(): void {
  if (staleRecoveryStarted) return;
  staleRecoveryStarted = true;
  const task = recoverStaleAnalyses().then(
    () => undefined,
    (error: unknown) => {
      staleRecoveryStarted = false;
      logger.error('analysis.stale_recovery_failed', { errorName: errorName(error) });
    },
  );
  scheduleBackground(task);
}

function isRecoveryCron(request: IncomingMessage): boolean {
  if (request.method !== 'GET') return false;
  const path = (request.url ?? '').split('?')[0];
  return path === '/api/cron/recover';
}

function handleRecoveryCron(response: ServerResponse): void {
  processOutbox();
  processCleanup();
  scheduleBackground(recoverStaleAnalyses().then(
    () => undefined,
    (error: unknown) => {
      logger.error('analysis.stale_recovery_failed', { errorName: errorName(error) });
    },
  ));
  response.statusCode = 200;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify({ data: { status: 'ok' } }));
}

function setMigrationFailureHeaders(response: ServerResponse): void {
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  const origin = process.env.FRONTEND_URL?.trim();
  if (origin) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Allow-Methods', CORS_METHODS.join(', '));
    response.setHeader('Access-Control-Allow-Headers', CORS_ALLOWED_HEADERS.join(', '));
    response.setHeader('Access-Control-Expose-Headers', CORS_EXPOSED_HEADERS.join(', '));
    response.setHeader('Vary', 'Origin');
  }
}

function sendMigrationFailure(response: ServerResponse): void {
  response.statusCode = 500;
  setMigrationFailureHeaders(response);
  response.end(JSON.stringify({
    error: {
      code: 'DATABASE_MIGRATION_FAILED',
      message: 'Database migration failed.',
    },
  }));
}

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  try {
    await ensureMigrations();
  } catch (error) {
    logger.error('database.migrations_failed', { errorName: errorName(error) });
    if (!response.headersSent) {
      sendMigrationFailure(response);
    } else {
      response.end();
    }
    return;
  }
  if (isRecoveryCron(request)) {
    handleRecoveryCron(response);
    return;
  }
  processOutbox();
  processCleanup();
  processStaleAnalyses();
  response.once('finish', processOutbox);
  return app(request as never, response as never);
}
