jest.mock('../../../src/server', () => ({
  createRuntimeApp: jest.fn(() => jest.fn()),
  recoverStaleAnalyses: jest.fn(async () => undefined),
  drainPendingTrainingGenerations: jest.fn(async () => 0),
}));
jest.mock('../../../src/config/database', () => ({ pool: {} }));
jest.mock('../../../src/config/mailer', () => ({
  mailer: { sendMail: jest.fn() },
  mailFrom: 'from@example.com',
}));
jest.mock('../../../src/database/auto-migrate', () => ({
  runPendingMigrations: jest.fn(),
  assertSchemaCurrent: jest.fn(),
}));
jest.mock('../../../src/modules/mail/outbox-mail.service', () => ({
  processMailOutbox: jest.fn(async () => 0),
}));
jest.mock('../../../src/modules/ops/cleanup', () => ({
  cleanupIfDue: jest.fn(async () => undefined),
}));
jest.mock('../../../src/modules/training/training.digest', () => ({
  enqueueWeeklyTrainingDigests: jest.fn(async () => 0),
}));
jest.mock('@vercel/functions', () => ({ waitUntil: jest.fn() }));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitUntil } from '@vercel/functions';
import { assertSchemaCurrent, runPendingMigrations } from '../../../src/database/auto-migrate';
import { cleanupIfDue } from '../../../src/modules/ops/cleanup';
import { processMailOutbox } from '../../../src/modules/mail/outbox-mail.service';
import { recoverStaleAnalyses, drainPendingTrainingGenerations } from '../../../src/server';
import { enqueueWeeklyTrainingDigests } from '../../../src/modules/training/training.digest';

const runPendingMigrationsMock = runPendingMigrations as jest.Mock;
const assertSchemaCurrentMock = assertSchemaCurrent as jest.Mock;
const cleanupIfDueMock = cleanupIfDue as jest.Mock;
const processMailOutboxMock = processMailOutbox as jest.Mock;
const recoverStaleAnalysesMock = recoverStaleAnalyses as jest.Mock;
const drainPendingTrainingGenerationsMock = drainPendingTrainingGenerations as jest.Mock;
const enqueueWeeklyTrainingDigestsMock = enqueueWeeklyTrainingDigests as jest.Mock;
const waitUntilMock = waitUntil as jest.Mock;

const apiIndex = require('../../../api/index') as {
  default: (request: unknown, response: unknown) => Promise<unknown>;
  shouldRunRuntimeMigrations: (input?: Record<string, string | undefined>) => boolean;
  shouldRunBackgroundMaintenance: (input?: Record<string, string | undefined>) => boolean;
  resetStaleRecoveryForTests: () => void;
  resetMigrationsForTests: () => void;
};
const handler = apiIndex.default;

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function emptyResponse() {
  return {
    headersSent: false,
    statusCode: 200,
    setHeader: jest.fn(),
    end: jest.fn(),
    once: jest.fn(),
  };
}

describe('api/index Vercel handler', () => {
  const originalFrontendUrl = process.env.FRONTEND_URL;
  const originalCronSecret = process.env.CRON_SECRET;
  const originalVercelEnv = process.env.VERCEL_ENV;
  const originalRunRuntimeMigrations = process.env.RUN_RUNTIME_MIGRATIONS;
  const originalRunBackgroundMaintenance = process.env.RUN_BACKGROUND_MAINTENANCE;

  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://app.example.com';
    delete process.env.CRON_SECRET;
    delete process.env.VERCEL_ENV;
    delete process.env.RUN_RUNTIME_MIGRATIONS;
    delete process.env.RUN_BACKGROUND_MAINTENANCE;
    jest.clearAllMocks();
    runPendingMigrationsMock.mockResolvedValue([]);
    assertSchemaCurrentMock.mockResolvedValue(undefined);
    apiIndex.resetStaleRecoveryForTests();
    apiIndex.resetMigrationsForTests();
  });

  afterAll(() => {
    if (originalFrontendUrl === undefined) {
      delete process.env.FRONTEND_URL;
    } else {
      process.env.FRONTEND_URL = originalFrontendUrl;
    }
    if (originalCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalCronSecret;
    if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalVercelEnv;
    if (originalRunRuntimeMigrations === undefined) delete process.env.RUN_RUNTIME_MIGRATIONS;
    else process.env.RUN_RUNTIME_MIGRATIONS = originalRunRuntimeMigrations;
    if (originalRunBackgroundMaintenance === undefined) delete process.env.RUN_BACKGROUND_MAINTENANCE;
    else process.env.RUN_BACKGROUND_MAINTENANCE = originalRunBackgroundMaintenance;
  });

  it('returns a CORS-enabled error envelope when migrations fail', async () => {
    runPendingMigrationsMock.mockRejectedValueOnce(new Error('migration failed'));
    const response = {
      headersSent: false,
      statusCode: 200,
      setHeader: jest.fn(),
      end: jest.fn(),
      once: jest.fn(),
    };

    await handler({}, response);

    expect(response.statusCode).toBe(500);
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'application/json; charset=utf-8');
    expect(response.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', 'https://app.example.com');
    expect(response.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Credentials', 'true');
    expect(JSON.parse(response.end.mock.calls[0]?.[0] as string)).toEqual({
      error: {
        code: 'DATABASE_MIGRATION_FAILED',
        message: 'Database migration failed.',
      },
    });
  });

  it('schedules outbox, cleanup, and stale recovery after migrations succeed', async () => {
    runPendingMigrationsMock.mockResolvedValueOnce([]);
    const response = {
      headersSent: false,
      statusCode: 200,
      setHeader: jest.fn(),
      end: jest.fn(),
      once: jest.fn(),
    };

    await handler({}, response);

    expect(processMailOutboxMock).toHaveBeenCalledTimes(1);
    expect(cleanupIfDueMock).toHaveBeenCalledTimes(1);
    expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(1);
    expect(drainPendingTrainingGenerationsMock).toHaveBeenCalledTimes(1);
    expect(waitUntilMock).toHaveBeenCalled();
  });

  it('throttles stale recovery per warm instance and retries immediately after a failure', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      runPendingMigrationsMock.mockResolvedValue([]);
      await handler({}, emptyResponse());
      await flush();
      await handler({}, emptyResponse());
      await flush();
      expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(1);

      now.mockReturnValue(1_060_000);
      await handler({}, emptyResponse());
      await flush();
      expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(2);

      recoverStaleAnalysesMock.mockRejectedValueOnce(new Error('db down'));
      now.mockReturnValue(1_120_000);
      await handler({}, emptyResponse());
      await flush();
      expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(3);

      await handler({}, emptyResponse());
      await flush();
      expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(4);
    } finally {
      now.mockRestore();
    }
  });

  it('single-flights and throttles per-request maintenance across concurrent requests', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
    try {
      runPendingMigrationsMock.mockResolvedValue([]);
      let release!: () => void;
      const pending = new Promise<number>((resolve) => {
        release = () => resolve(0);
      });
      processMailOutboxMock.mockReturnValueOnce(pending);
      const responses = Array.from({ length: 5 }, () => emptyResponse());
      await Promise.all(responses.map((response) => handler({}, response)));
      await flush();

      expect(processMailOutboxMock).toHaveBeenCalledTimes(1);
      expect(cleanupIfDueMock).toHaveBeenCalledTimes(1);
      expect(drainPendingTrainingGenerationsMock).toHaveBeenCalledTimes(1);
      expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(1);
      expect(waitUntilMock).toHaveBeenCalled();

      release();
      await flush();

      await handler({}, emptyResponse());
      await flush();
      expect(processMailOutboxMock).toHaveBeenCalledTimes(1);
      expect(drainPendingTrainingGenerationsMock).toHaveBeenCalledTimes(1);

      now.mockReturnValue(5_000_000 + 15_000);
      await handler({}, emptyResponse());
      await flush();
      expect(processMailOutboxMock).toHaveBeenCalledTimes(2);
      expect(drainPendingTrainingGenerationsMock).toHaveBeenCalledTimes(2);
      expect(cleanupIfDueMock).toHaveBeenCalledTimes(1);
      expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it('queues a forced outbox pass on response finish so new OTP rows send immediately', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(6_000_000);
    try {
      runPendingMigrationsMock.mockResolvedValue([]);
      let onFinish: (() => void) | undefined;
      const response = {
        headersSent: false,
        statusCode: 200,
        setHeader: jest.fn(),
        end: jest.fn(),
        once: jest.fn((event: string, callback: () => void) => {
          if (event === 'finish') onFinish = callback;
        }),
      };
      await handler({}, response);
      await flush();
      expect(processMailOutboxMock).toHaveBeenCalledTimes(1);

      onFinish?.();
      await flush();
      await flush();
      expect(processMailOutboxMock).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('runs all maintenance immediately in the recovery cron even when per-request throttle is active', async () => {
    process.env.CRON_SECRET = 'cron-secret-value';
    const now = jest.spyOn(Date, 'now').mockReturnValue(2_000_000);
    try {
      runPendingMigrationsMock.mockResolvedValue([]);
      await handler({}, emptyResponse());
      await flush();
      expect(processMailOutboxMock).toHaveBeenCalledTimes(1);
      expect(cleanupIfDueMock).toHaveBeenCalledTimes(1);
      expect(drainPendingTrainingGenerationsMock).toHaveBeenCalledTimes(1);
      expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(1);

      const response = {
        headersSent: false,
        statusCode: 0,
        setHeader: jest.fn(),
        end: jest.fn(),
        once: jest.fn(),
      };
      await handler({
        method: 'GET',
        url: '/api/cron/recover',
        headers: { authorization: 'Bearer cron-secret-value' },
      }, response);
      await flush();
      expect(response.statusCode).toBe(200);
      expect(processMailOutboxMock).toHaveBeenCalledTimes(2);
      expect(cleanupIfDueMock).toHaveBeenCalledTimes(2);
      expect(drainPendingTrainingGenerationsMock).toHaveBeenCalledTimes(2);
      expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(2);
      expect(enqueueWeeklyTrainingDigestsMock).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it('handles the recovery cron route with a lightweight 200 JSON response', async () => {
    process.env.CRON_SECRET = 'cron-secret-value';
    runPendingMigrationsMock.mockResolvedValueOnce([]);
    const response = {
      headersSent: false,
      statusCode: 0,
      setHeader: jest.fn(),
      end: jest.fn(),
      once: jest.fn(),
    };

    await handler({
      method: 'GET',
      url: '/api/cron/recover',
      headers: { authorization: 'Bearer cron-secret-value' },
    }, response);

    expect(response.statusCode).toBe(200);
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'application/json; charset=utf-8');
    expect(JSON.parse(response.end.mock.calls[0]?.[0] as string)).toEqual({ data: { status: 'ok' } });
    expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(1);
    expect(drainPendingTrainingGenerationsMock).toHaveBeenCalledTimes(1);
    expect(enqueueWeeklyTrainingDigestsMock).toHaveBeenCalledTimes(1);
    expect(waitUntilMock).toHaveBeenCalled();
  });

  it('requires the configured CRON_SECRET bearer token for the recovery cron', async () => {
    process.env.CRON_SECRET = 'cron-secret-value';
    const unauthorized = {
      headersSent: false,
      statusCode: 0,
      setHeader: jest.fn(),
      end: jest.fn(),
      once: jest.fn(),
    };
    await handler({ method: 'GET', url: '/api/cron/recover', headers: {} }, unauthorized);
    expect(unauthorized.statusCode).toBe(401);
    expect(JSON.parse(unauthorized.end.mock.calls[0]?.[0] as string))
      .toEqual({ error: { code: 'AUTH_REQUIRED', message: 'Authentication is required.' } });
    expect(recoverStaleAnalysesMock).not.toHaveBeenCalled();
    expect(processMailOutboxMock).not.toHaveBeenCalled();

    const wrong = {
      headersSent: false,
      statusCode: 0,
      setHeader: jest.fn(),
      end: jest.fn(),
      once: jest.fn(),
    };
    await handler({
      method: 'GET',
      url: '/api/cron/recover',
      headers: { authorization: 'Bearer wrong-secret' },
    }, wrong);
    expect(wrong.statusCode).toBe(401);

    const authorized = {
      headersSent: false,
      statusCode: 0,
      setHeader: jest.fn(),
      end: jest.fn(),
      once: jest.fn(),
    };
    await handler({
      method: 'GET',
      url: '/api/cron/recover',
      headers: { authorization: 'Bearer cron-secret-value' },
    }, authorized);
    expect(authorized.statusCode).toBe(200);
    expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(1);
  });

  it('fails closed with 401 when CRON_SECRET is missing in production', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    delete process.env.CRON_SECRET;
    const response = {
      headersSent: false,
      statusCode: 0,
      setHeader: jest.fn(),
      end: jest.fn(),
      once: jest.fn(),
    };
    try {
      await handler({ method: 'GET', url: '/api/cron/recover', headers: {} }, response);
    } finally {
      process.env.NODE_ENV = previousNodeEnv;
    }
    expect(response.statusCode).toBe(401);
    expect(JSON.parse(response.end.mock.calls[0]?.[0] as string))
      .toEqual({ error: { code: 'AUTH_REQUIRED', message: 'Authentication is required.' } });
    expect(recoverStaleAnalysesMock).not.toHaveBeenCalled();
  });

  it('defaults Vercel runtime migrations to assert-only and previews to no maintenance', async () => {
    process.env.VERCEL_ENV = 'preview';
    expect(apiIndex.shouldRunRuntimeMigrations({ VERCEL_ENV: 'preview' })).toBe(false);
    expect(apiIndex.shouldRunRuntimeMigrations({ VERCEL_ENV: 'production' })).toBe(false);
    expect(apiIndex.shouldRunRuntimeMigrations({ VERCEL: '1' })).toBe(false);
    expect(apiIndex.shouldRunRuntimeMigrations({})).toBe(true);
    expect(apiIndex.shouldRunRuntimeMigrations({ RUN_RUNTIME_MIGRATIONS: 'false' })).toBe(false);
    expect(apiIndex.shouldRunRuntimeMigrations({ RUN_RUNTIME_MIGRATIONS: 'true', VERCEL_ENV: 'preview' })).toBe(true);
    expect(apiIndex.shouldRunRuntimeMigrations({ RUN_RUNTIME_MIGRATIONS: 'true', VERCEL_ENV: 'production' })).toBe(false);
    expect(apiIndex.shouldRunRuntimeMigrations({ RUN_RUNTIME_MIGRATIONS: 'true', VERCEL: '1' })).toBe(false);

    expect(apiIndex.shouldRunBackgroundMaintenance({ VERCEL_ENV: 'preview' })).toBe(false);
    expect(apiIndex.shouldRunBackgroundMaintenance({ VERCEL_ENV: 'development' })).toBe(false);
    expect(apiIndex.shouldRunBackgroundMaintenance({ VERCEL_ENV: 'production' })).toBe(true);
    expect(apiIndex.shouldRunBackgroundMaintenance({})).toBe(true);
    expect(apiIndex.shouldRunBackgroundMaintenance({
      VERCEL_ENV: 'preview',
      RUN_BACKGROUND_MAINTENANCE: 'true',
    })).toBe(true);
    expect(apiIndex.shouldRunBackgroundMaintenance({
      VERCEL_ENV: 'production',
      RUN_BACKGROUND_MAINTENANCE: 'false',
    })).toBe(false);

    const response = emptyResponse();
    await handler({ method: 'GET', url: '/api/v1/health', headers: {} }, response);

    expect(runPendingMigrationsMock).not.toHaveBeenCalled();
    expect(assertSchemaCurrentMock).toHaveBeenCalledWith({});
    expect(processMailOutboxMock).not.toHaveBeenCalled();
    expect(cleanupIfDueMock).not.toHaveBeenCalled();
    expect(recoverStaleAnalysesMock).not.toHaveBeenCalled();
  });

  it('keeps background maintenance enabled when runtime migrations are disabled', async () => {
    process.env.VERCEL_ENV = 'production';
    process.env.RUN_RUNTIME_MIGRATIONS = 'false';
    const response = emptyResponse();
    await handler({ method: 'GET', url: '/api/v1/health', headers: {} }, response);

    expect(runPendingMigrationsMock).not.toHaveBeenCalled();
    expect(assertSchemaCurrentMock).toHaveBeenCalledTimes(1);
    expect(processMailOutboxMock).toHaveBeenCalledTimes(1);
    expect(cleanupIfDueMock).toHaveBeenCalledTimes(1);
    expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(1);

    apiIndex.resetMigrationsForTests();
    process.env.RUN_BACKGROUND_MAINTENANCE = 'false';
    process.env.RUN_RUNTIME_MIGRATIONS = 'true';
    runPendingMigrationsMock.mockClear();
    assertSchemaCurrentMock.mockClear();
    processMailOutboxMock.mockClear();
    await handler({ method: 'GET', url: '/api/v1/health', headers: {} }, emptyResponse());
    // Production Vercel never runs runtime DDL even when the flag is inherited as true.
    expect(runPendingMigrationsMock).not.toHaveBeenCalled();
    expect(assertSchemaCurrentMock).toHaveBeenCalledTimes(1);
    expect(processMailOutboxMock).not.toHaveBeenCalled();

    apiIndex.resetMigrationsForTests();
    process.env.VERCEL_ENV = 'preview';
    await handler({ method: 'GET', url: '/api/v1/health', headers: {} }, emptyResponse());
    expect(runPendingMigrationsMock).toHaveBeenCalledTimes(1);
  });

  it('fails closed with 500 when schema verification finds missing migrations', async () => {
    process.env.RUN_RUNTIME_MIGRATIONS = 'false';
    assertSchemaCurrentMock.mockRejectedValueOnce(new Error('missing migration'));
    const response = emptyResponse();

    await handler({ method: 'GET', url: '/api/v1/health', headers: {} }, response);

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.end.mock.calls[0]?.[0] as string)).toEqual({
      error: {
        code: 'DATABASE_MIGRATION_FAILED',
        message: 'Database migration failed.',
      },
    });
  });

  it('configures a daily Vercel cron without running migrations during build', () => {
    const vercel = JSON.parse(readFileSync(join(__dirname, '../../../vercel.json'), 'utf8')) as {
      buildCommand?: string;
      crons?: Array<{ path: string; schedule: string }>;
    };
    expect(vercel.buildCommand).toBe('npm run build');
    expect(vercel.crons).toEqual([{ path: '/api/cron/recover', schedule: '0 3 * * *' }]);
  });
});
