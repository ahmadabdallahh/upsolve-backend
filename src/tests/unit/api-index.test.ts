jest.mock('../../../src/server', () => ({
  createRuntimeApp: jest.fn(() => jest.fn()),
  recoverStaleAnalyses: jest.fn(async () => undefined),
}));
jest.mock('../../../src/config/database', () => ({ pool: {} }));
jest.mock('../../../src/config/mailer', () => ({
  mailer: { sendMail: jest.fn() },
  mailFrom: 'from@example.com',
}));
jest.mock('../../../src/database/auto-migrate', () => ({
  runPendingMigrations: jest.fn(),
}));
jest.mock('../../../src/modules/mail/outbox-mail.service', () => ({
  processMailOutbox: jest.fn(async () => 0),
}));
jest.mock('../../../src/modules/ops/cleanup', () => ({
  cleanupIfDue: jest.fn(async () => undefined),
}));
jest.mock('@vercel/functions', () => ({ waitUntil: jest.fn() }));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitUntil } from '@vercel/functions';
import { runPendingMigrations } from '../../../src/database/auto-migrate';
import { cleanupIfDue } from '../../../src/modules/ops/cleanup';
import { processMailOutbox } from '../../../src/modules/mail/outbox-mail.service';
import { recoverStaleAnalyses } from '../../../src/server';

const runPendingMigrationsMock = runPendingMigrations as jest.Mock;
const cleanupIfDueMock = cleanupIfDue as jest.Mock;
const processMailOutboxMock = processMailOutbox as jest.Mock;
const recoverStaleAnalysesMock = recoverStaleAnalyses as jest.Mock;
const waitUntilMock = waitUntil as jest.Mock;

const handler = (
  require('../../../api/index') as {
    default: (request: unknown, response: unknown) => Promise<unknown>;
  }
).default;

describe('api/index Vercel handler', () => {
  const originalFrontendUrl = process.env.FRONTEND_URL;

  beforeEach(() => {
    process.env.FRONTEND_URL = 'https://app.example.com';
    jest.clearAllMocks();
  });

  afterAll(() => {
    if (originalFrontendUrl === undefined) {
      delete process.env.FRONTEND_URL;
    } else {
      process.env.FRONTEND_URL = originalFrontendUrl;
    }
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
    expect(waitUntilMock).toHaveBeenCalled();
  });

  it('handles the recovery cron route with a lightweight 200 JSON response', async () => {
    runPendingMigrationsMock.mockResolvedValueOnce([]);
    const response = {
      headersSent: false,
      statusCode: 0,
      setHeader: jest.fn(),
      end: jest.fn(),
      once: jest.fn(),
    };

    await handler({ method: 'GET', url: '/api/cron/recover' }, response);

    expect(response.statusCode).toBe(200);
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'application/json; charset=utf-8');
    expect(JSON.parse(response.end.mock.calls[0]?.[0] as string)).toEqual({ data: { status: 'ok' } });
    expect(recoverStaleAnalysesMock).toHaveBeenCalledTimes(1);
    expect(waitUntilMock).toHaveBeenCalled();
  });

  it('configures a daily Vercel cron for the recovery endpoint', () => {
    const vercel = JSON.parse(readFileSync(join(__dirname, '../../../vercel.json'), 'utf8')) as {
      crons?: Array<{ path: string; schedule: string }>;
    };
    expect(vercel.crons).toEqual([{ path: '/api/cron/recover', schedule: '0 3 * * *' }]);
  });
});
