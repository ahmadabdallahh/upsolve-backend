import type { Pool, PoolClient } from 'pg';
import { VerificationRepository } from '../../modules/auth/verification.repository';

function createRepository(accountId: string | null = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac') {
  const queries: Array<{ text: string; values?: unknown[] }> = [];
  const client = {
    query: jest.fn(async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      if (text.startsWith('SELECT id FROM users')) {
        return { rows: accountId ? [{ id: accountId }] : [] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  } as unknown as PoolClient;
  const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
  return { repository: new VerificationRepository(pool), queries };
}

const baseInput = {
  email: 'coder@example.com',
  userId: 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac',
  codeHash: 'a'.repeat(64),
  expiresAt: new Date(Date.now() + 60_000),
};

describe('VerificationRepository.issue', () => {
  it('allows password reset for verified accounts without restricting is_verified', async () => {
    const { repository, queries } = createRepository();

    await expect(repository.issue({ ...baseInput, purpose: 'password_reset' })).resolves.toBe(true);

    const accountQuery = queries.find((query) => query.text.startsWith('SELECT id FROM users'));
    expect(accountQuery?.text).toContain('($3::boolean IS NULL OR is_verified = $3)');
    expect(accountQuery?.values).toEqual([baseInput.userId, baseInput.email, null]);
  });

  it('keeps requiring unverified accounts for email verification', async () => {
    const { repository, queries } = createRepository();

    await expect(repository.issue({ ...baseInput, purpose: 'email_verification' })).resolves.toBe(true);

    const accountQuery = queries.find((query) => query.text.startsWith('SELECT id FROM users'));
    expect(accountQuery?.values).toEqual([baseInput.userId, baseInput.email, false]);
  });

  it('bypasses the recent-verification throttle and consumes old pending codes when forceNew is set', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: baseInput.userId }] };
        if (text.includes('created_at > now() - interval')) return { rows: [{ '?column?': 1 }] };
        return { rows: [], rowCount: 0 };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
    const repository = new VerificationRepository(pool);

    await expect(repository.issue({
      ...baseInput,
      purpose: 'email_verification',
      forceNew: true,
    })).resolves.toBe(true);

    expect(queries.some((query) => query.text.includes('created_at > now() - interval'))).toBe(false);
    const consume = queries.find((query) => query.text.includes('SET consumed_at = now()'));
    expect(consume?.text).toContain('WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL');
    const insert = queries.find((query) => query.text.includes('INSERT INTO email_verifications'));
    expect(insert).toBeDefined();
  });

  it('persists clear_password_on_confirm when issuing a claim verification', async () => {
    const { repository, queries } = createRepository();

    await expect(repository.issue({
      ...baseInput,
      purpose: 'email_verification',
      clearPasswordOnConfirm: true,
    })).resolves.toBe(true);

    const insert = queries.find((query) => query.text.includes('INSERT INTO email_verifications'));
    expect(insert?.text).toContain('clear_password_on_confirm');
    expect(insert?.values).toEqual([
      baseInput.userId,
      baseInput.codeHash,
      'email_verification',
      baseInput.expiresAt,
      true,
    ]);
  });
});

describe('VerificationRepository lock ordering and deadlock retry', () => {
  it('locks the user before the verification row when confirming email', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const codeHash = 'a'.repeat(64);
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: baseInput.userId }] };
        if (text.includes('FROM email_verifications ev')) {
          return {
            rows: [{
              id: 'verification-id',
              user_id: baseInput.userId,
              code_hash: codeHash,
              expires_at: new Date(Date.now() + 60_000),
              attempts: 0,
            }],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;

    await expect(new VerificationRepository(pool).confirmEmail({
      email: baseInput.email,
      userId: baseInput.userId,
      codeHash,
    })).resolves.toBe(true);

    const userLock = queries.findIndex((query) => query.text.startsWith('SELECT id FROM users'));
    const verificationLock = queries.findIndex((query) => query.text.includes('FROM email_verifications ev'));
    expect(userLock).toBeGreaterThanOrEqual(0);
    expect(userLock).toBeLessThan(verificationLock);
    expect(queries[userLock]?.text).toContain('FOR UPDATE');
    const update = queries.find((query) => query.text.includes('is_verified = true'));
    expect(update?.values).toEqual([baseInput.userId, false]);
    expect(update?.text).toContain('CASE WHEN $2::boolean THEN NULL');
    expect(update?.text).toContain('COALESCE(pending_password_hash, password_hash)');
    expect(update?.text).toContain('pending_password_hash = NULL');
  });

  it('retries a transaction once when PostgreSQL reports 40P01', async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    const failedQueries: string[] = [];
    const failedClient = {
      query: jest.fn(async (text: string) => {
        failedQueries.push(text);
        if (text.startsWith('SELECT id FROM users')) throw deadlock;
        return { rows: [] };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const retryClient = {
      query: jest.fn(async (text: string) => {
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: baseInput.userId }] };
        return { rows: [], rowCount: 0 };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = {
      connect: jest.fn()
        .mockResolvedValueOnce(failedClient)
        .mockResolvedValueOnce(retryClient),
    } as unknown as Pool;

    await expect(new VerificationRepository(pool).issue({ ...baseInput, purpose: 'email_verification' }))
      .resolves.toBe(true);
    expect(pool.connect).toHaveBeenCalledTimes(2);
    expect(failedQueries).toContain('ROLLBACK');
    expect(retryClient.release).toHaveBeenCalledWith(false);
  });

  it('updates the pending password even when claim issuance is throttled by the cooldown', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: baseInput.userId }] };
        if (text.includes('created_at > now() - interval')) return { rows: [{ '?column?': 1 }] };
        return { rows: [], rowCount: 0 };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
    const repository = new VerificationRepository(pool);

    await expect(repository.issue({
      ...baseInput,
      purpose: 'email_verification',
      pendingPasswordHash: 'victim-pending-hash',
      forceNew: false,
    })).resolves.toBe(false);

    const pendingUpdate = queries.find((query) => query.text.includes('SET pending_password_hash'));
    expect(pendingUpdate?.values).toEqual([baseInput.userId, 'victim-pending-hash']);
    expect(queries.some((query) => query.text.includes('SET consumed_at = now()'))).toBe(false);
    expect(queries.some((query) => query.text.includes('INSERT INTO email_verifications'))).toBe(false);
  });

  it('clears pending password and login lockout state on password reset', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const codeHash = 'a'.repeat(64);
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: baseInput.userId }] };
        if (text.includes('FROM email_verifications ev')) {
          return {
            rows: [{
              id: 'verification-id',
              user_id: baseInput.userId,
              code_hash: codeHash,
              expires_at: new Date(Date.now() + 60_000),
              attempts: 0,
            }],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
    await expect(new VerificationRepository(pool).resetPassword({
      email: baseInput.email,
      userId: baseInput.userId,
      codeHash,
      passwordHash: 'new-password-hash',
    })).resolves.toBe(true);
    const update = queries.find((query) => query.text.includes('pending_password_hash = NULL'));
    expect(update?.text).toContain('failed_login_attempts = 0');
    expect(update?.text).toContain('locked_until = NULL');
    expect(update?.values).toEqual(['new-password-hash', baseInput.userId]);
  });
});
