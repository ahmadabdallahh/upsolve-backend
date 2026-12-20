import type { Pool } from 'pg';
import { sharedRedisHealth, type SharedRedisHealth } from '../../config/redis';
import { mailProviderStatus, type MailProviderStatus } from '../mail/mail-provider-chain';

export interface BackendHealth {
  database: {
    status: 'ok' | 'error';
    pool: {
      total: number;
      idle: number;
      waiting: number;
      max: number | null;
    };
  };
  outbox: {
    status: 'ok' | 'error';
    pending: number;
    sent: number;
    failed: number;
  };
  cache: {
    redis: SharedRedisHealth;
  };
  mail: MailProviderStatus;
}

export async function collectBackendHealth(pool: Pool): Promise<BackendHealth> {
  const poolHealth = {
    total: pool.totalCount ?? 0,
    idle: pool.idleCount ?? 0,
    waiting: pool.waitingCount ?? 0,
    max: typeof pool.options?.max === 'number' ? pool.options.max : null,
  };
  const outbox = { status: 'ok' as 'ok' | 'error', pending: 0, sent: 0, failed: 0 };
  let databaseStatus: 'ok' | 'error' = 'ok';
  try {
    const result = await pool.query<{ status: string; count: number | string }>(
      'SELECT status, COUNT(*)::int AS count FROM mail_outbox GROUP BY status',
    );
    for (const row of result.rows) {
      const count = Number(row.count) || 0;
      if (row.status === 'pending') outbox.pending = count;
      else if (row.status === 'sent') outbox.sent = count;
      else if (row.status === 'failed') outbox.failed = count;
    }
  } catch {
    databaseStatus = 'error';
    outbox.status = 'error';
  }
  return {
    database: { status: databaseStatus, pool: poolHealth },
    outbox,
    cache: { redis: sharedRedisHealth() },
    mail: mailProviderStatus(),
  };
}

export function readinessChecks(health: BackendHealth): BackendHealth {
  return health;
}
