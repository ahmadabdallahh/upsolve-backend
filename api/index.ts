import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import {
  CORS_ALLOWED_HEADERS,
  CORS_EXPOSED_HEADERS,
  CORS_METHODS,
} from '../src/app';
import {
  createRuntimeApp,
  drainPendingTrainingGenerations,
  recoverStaleAnalyses,
} from '../src/server';
import { pool } from '../src/config/database';
import { env } from '../src/config/env';
import { mailer, mailFrom } from '../src/config/mailer';
import { runPendingMigrations } from '../src/database/auto-migrate';
import { processMailOutbox } from '../src/modules/mail/outbox-mail.service';
import { cleanupIfDue } from '../src/modules/ops/cleanup';
import { enqueueWeeklyTrainingDigests } from '../src/modules/training/training.digest';
import { logger } from '../src/utils/logger';
import { safeEqual } from '../src/utils/safe-equal';

const app = createRuntimeApp();
let migrationsPromise: Promise<void> | undefined;
let staleRecoveryStarted = false;
let lastStaleRecoveryAt = 0;
const STALE_RECOVERY_THROTTLE_MS = 60_000;

export function resetStaleRecoveryForTests(): void {
  staleRecoveryStarted = false;
  lastStaleRecoveryAt = 0;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

export function shouldRunRuntimeMigrations(input: Record<string, string | undefined> = process.env): boolean {
  const vercelEnv = input.VERCEL_ENV?.trim().toLowerCase();
  return !vercelEnv || vercelEnv === 'production';
}

function ensureMigrations(): Promise<void> {
  if (!shouldRunRuntimeMigrations()) return Promise.resolve();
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

function processPendingTraining(): void {
  scheduleBackground(drainPendingTrainingGenerations().then(
    () => undefined,
    (error: unknown) => {
      logger.error('training.generation_drain_failed', { errorName: errorName(error) });
    },
  ));
}

function processWeeklyDigests(): void {
  scheduleBackground(enqueueWeeklyTrainingDigests(pool, {
    hmacSecret: env.TOKEN_HMAC_SECRET,
    frontendUrl: env.FRONTEND_URL,
  }).then(
    () => undefined,
    (error: unknown) => {
      logger.error('training.weekly_digest_failed', { errorName: errorName(error) });
    },
  ));
}

function processStaleAnalyses(): void {
  if (staleRecoveryStarted) return;
  const now = Date.now();
  if (lastStaleRecoveryAt !== 0 && now - lastStaleRecoveryAt < STALE_RECOVERY_THROTTLE_MS) return;
  staleRecoveryStarted = true;
  lastStaleRecoveryAt = now;
  const task = recoverStaleAnalyses().then(
    () => undefined,
    (error: unknown) => {
      lastStaleRecoveryAt = 0;
      logger.error('analysis.stale_recovery_failed', { errorName: errorName(error) });
    },
  ).finally(() => {
    staleRecoveryStarted = false;
  });
  scheduleBackground(task);
}

function isRecoveryCron(request: IncomingMessage): boolean {
  if (request.method !== 'GET') return false;
  const path = (request.url ?? '').split('?')[0];
  return path === '/api/cron/recover';
}

function isCronAuthorized(request: IncomingMessage): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers?.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  const supplied = typeof value === 'string'
    ? value.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
    : undefined;
  return safeEqual(supplied, secret);
}

function sendCronUnauthorized(response: ServerResponse): void {
  response.statusCode = 401;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify({
    error: {
      code: 'AUTH_REQUIRED',
      message: 'Authentication is required.',
    },
  }));
}

function handleRecoveryCron(response: ServerResponse): void {
  processOutbox();
  processCleanup();
  processPendingTraining();
  processWeeklyDigests();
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
  const recoveryCron = isRecoveryCron(request);
  if (recoveryCron && !isCronAuthorized(request)) {
    sendCronUnauthorized(response);
    return;
  }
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
  const runMaintenance = shouldRunRuntimeMigrations();
  if (recoveryCron) {
    if (runMaintenance) {
      handleRecoveryCron(response);
    } else {
      response.statusCode = 200;
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.end(JSON.stringify({ data: { status: 'ok' } }));
    }
    return;
  }
  if (runMaintenance) {
    processOutbox();
    processCleanup();
    processPendingTraining();
    processStaleAnalyses();
    response.once('finish', processOutbox);
  }
  return app(request as never, response as never);
}
