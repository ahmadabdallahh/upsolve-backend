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
import { assertSchemaCurrent, runPendingMigrations } from '../src/database/auto-migrate';
import { processMailOutbox } from '../src/modules/mail/outbox-mail.service';
import { cleanupIfDue } from '../src/modules/ops/cleanup';
import { enqueueWeeklyTrainingDigests } from '../src/modules/training/training.digest';
import { logger } from '../src/utils/logger';
import { safeEqual } from '../src/utils/safe-equal';

const app = createRuntimeApp();
let migrationsPromise: Promise<void> | undefined;

const OUTBOX_THROTTLE_MS = 15_000;
const PENDING_TRAINING_THROTTLE_MS = 15_000;
const CLEANUP_THROTTLE_MS = 60_000;
const STALE_RECOVERY_THROTTLE_MS = 60_000;

interface MaintenanceState {
  inflight?: Promise<void>;
  lastStartedAt: number;
  throttleMs: number;
  forceQueued?: boolean;
}

const maintenance: Record<'outbox' | 'cleanup' | 'pendingTraining' | 'stale' | 'digest', MaintenanceState> = {
  outbox: { lastStartedAt: 0, throttleMs: OUTBOX_THROTTLE_MS },
  cleanup: { lastStartedAt: 0, throttleMs: CLEANUP_THROTTLE_MS },
  pendingTraining: { lastStartedAt: 0, throttleMs: PENDING_TRAINING_THROTTLE_MS },
  stale: { lastStartedAt: 0, throttleMs: STALE_RECOVERY_THROTTLE_MS },
  digest: { lastStartedAt: 0, throttleMs: 60_000 },
};

export function resetMaintenanceForTests(): void {
  for (const state of Object.values(maintenance)) {
    state.inflight = undefined;
    state.lastStartedAt = 0;
    state.forceQueued = false;
  }
}

export function resetStaleRecoveryForTests(): void {
  resetMaintenanceForTests();
}

export function resetMigrationsForTests(): void {
  migrationsPromise = undefined;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function explicitBooleanFlag(value: string | undefined): boolean | undefined {
  const normalized = value?.trim().toLowerCase();
  if (normalized && ['false', '0', 'no'].includes(normalized)) return false;
  if (normalized && ['true', '1', 'yes'].includes(normalized)) return true;
  return undefined;
}

function isVercelRuntime(input: Record<string, string | undefined>): boolean {
  return Boolean(input.VERCEL_ENV?.trim()) || input.VERCEL?.trim() === '1';
}

function isVercelProduction(input: Record<string, string | undefined>): boolean {
  const vercelEnv = input.VERCEL_ENV?.trim().toLowerCase();
  if (vercelEnv) return vercelEnv === 'production';
  return input.VERCEL?.trim() === '1';
}

export function shouldRunRuntimeMigrations(input: Record<string, string | undefined> = process.env): boolean {
  // Why: production DDL must come from the explicit deploy migration job; even an
  // inherited RUN_RUNTIME_MIGRATIONS=true cannot re-enable DDL inside prod requests.
  if (isVercelProduction(input)) return false;
  const explicit = explicitBooleanFlag(input.RUN_RUNTIME_MIGRATIONS);
  if (explicit !== undefined) return explicit;
  // Default: assert-only on Vercel (production and preview); local dev/test may migrate.
  return !isVercelRuntime(input);
}

export function shouldRunBackgroundMaintenance(input: Record<string, string | undefined> = process.env): boolean {
  const explicit = explicitBooleanFlag(input.RUN_BACKGROUND_MAINTENANCE);
  if (explicit !== undefined) return explicit;
  const vercelEnv = input.VERCEL_ENV?.trim().toLowerCase();
  return vercelEnv !== 'preview' && vercelEnv !== 'development';
}

function ensureMigrations(): Promise<void> {
  if (!migrationsPromise) {
    const task = shouldRunRuntimeMigrations()
      ? runPendingMigrations(pool).then(() => undefined)
      : assertSchemaCurrent(pool);
    migrationsPromise = task.catch((error: unknown) => {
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

function runMaintenance(
  state: MaintenanceState,
  run: () => Promise<void>,
  options: { force?: boolean; onError?: (error: unknown) => void } = {},
): void {
  const startRun = (): void => {
    state.lastStartedAt = Date.now();
    const task = run()
      .catch((error: unknown) => {
        state.lastStartedAt = 0;
        options.onError?.(error);
      })
      .finally(() => {
        if (state.inflight === task) state.inflight = undefined;
      });
    state.inflight = task;
    scheduleBackground(task);
  };

  if (state.inflight) {
    if (options.force && !state.forceQueued) {
      // Force runs (cron/response-finish outbox) must not be dropped by an
      // in-flight throttled pass; queue exactly one follow-up pass.
      state.forceQueued = true;
      const queued = state.inflight.then(() => {
        state.forceQueued = false;
        startRun();
      });
      scheduleBackground(queued);
    } else {
      scheduleBackground(state.inflight);
    }
    return;
  }
  const now = Date.now();
  if (
    !options.force
    && state.lastStartedAt !== 0
    && now - state.lastStartedAt < state.throttleMs
  ) {
    return;
  }
  startRun();
}

function processOutbox(force = false): void {
  runMaintenance(
    maintenance.outbox,
    () => processMailOutbox(pool, mailer, mailFrom).then(() => undefined),
    {
      force,
      onError: (error) => logger.error('mail_outbox.process_failed', { errorName: errorName(error) }),
    },
  );
}

function processCleanup(force = false): void {
  runMaintenance(
    maintenance.cleanup,
    () => cleanupIfDue(pool).then((counts) => {
      if (!counts) return;
      const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
      if (total > 0) logger.info('ops.cleanup_completed', { count: total });
    }),
    {
      force,
      onError: (error) => logger.error('ops.cleanup_failed', { errorName: errorName(error) }),
    },
  );
}

function processPendingTraining(force = false): void {
  runMaintenance(
    maintenance.pendingTraining,
    () => drainPendingTrainingGenerations().then(() => undefined),
    {
      force,
      onError: (error) => logger.error('training.generation_drain_failed', {
        errorName: errorName(error),
      }),
    },
  );
}

function processWeeklyDigests(force = false): void {
  runMaintenance(
    maintenance.digest,
    () => enqueueWeeklyTrainingDigests(pool, {
      hmacSecret: env.TOKEN_HMAC_SECRET,
      frontendUrl: env.FRONTEND_URL,
    }).then(() => undefined),
    {
      force,
      onError: (error) => logger.error('training.weekly_digest_failed', {
        errorName: errorName(error),
      }),
    },
  );
}

function processStaleAnalyses(force = false): void {
  runMaintenance(
    maintenance.stale,
    () => recoverStaleAnalyses().then(() => undefined),
    {
      force,
      onError: (error) => logger.error('analysis.stale_recovery_failed', {
        errorName: errorName(error),
      }),
    },
  );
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
  processOutbox(true);
  processCleanup(true);
  processPendingTraining(true);
  processWeeklyDigests(true);
  processStaleAnalyses(true);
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
  const runMaintenanceEnabled = shouldRunBackgroundMaintenance();
  if (recoveryCron) {
    if (runMaintenanceEnabled) {
      handleRecoveryCron(response);
    } else {
      response.statusCode = 200;
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.end(JSON.stringify({ data: { status: 'ok' } }));
    }
    return;
  }
  if (runMaintenanceEnabled) {
    processOutbox();
    processCleanup();
    processPendingTraining();
    processStaleAnalyses();
    response.once('finish', () => processOutbox(true));
  }
  return app(request as never, response as never);
}
