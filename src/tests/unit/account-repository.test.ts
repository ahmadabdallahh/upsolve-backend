import type { Pool, PoolClient } from 'pg';
import { PostgresAccountRepository } from '../../modules/users/account.repository';
import { RBAC_ADMIN_ADVISORY_LOCK_SQL } from '../../modules/rbac/rbac.constants';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';

function makePool(handler: (text: string) => unknown): { pool: Pool; queries: string[] } {
  const queries: string[] = [];
  const client = {
    query: jest.fn(async (text: string) => {
      queries.push(text);
      return handler(text);
    }),
    release: jest.fn(),
  } as unknown as PoolClient;
  return { pool: { connect: jest.fn(async () => client) } as unknown as Pool, queries };
}

describe('PostgresAccountRepository last-admin guard', () => {
  it('blocks deactivating the only active admin without updating or revoking sessions', async () => {
    const { pool, queries } = makePool((text) => {
      if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      return { rows: [], rowCount: 0 };
    });

    await expect(new PostgresAccountRepository(pool).deactivateAccount(userId)).resolves.toBe('last_admin');
    expect(queries).toContain(RBAC_ADMIN_ADVISORY_LOCK_SQL);
    expect(queries.indexOf(RBAC_ADMIN_ADVISORY_LOCK_SQL))
      .toBeLessThan(queries.findIndex((text) => text.includes("role = 'admin'") && text.includes('FOR UPDATE')));
    expect(queries.some((text) => text.includes("role = 'admin'") && text.includes('FOR UPDATE'))).toBe(true);
    expect(queries.some((text) => text.startsWith('UPDATE users'))).toBe(false);
    expect(queries.some((text) => text.includes('DELETE FROM session'))).toBe(false);
  });

  it('deactivates an admin when another active admin exists and still revokes sessions', async () => {
    const { pool, queries } = makePool((text) => {
      if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }, { id: 'other-admin' }] };
      if (text.startsWith('UPDATE users')) return { rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });

    await expect(new PostgresAccountRepository(pool).deactivateAccount(userId)).resolves.toBe('ok');
    expect(queries.some((text) => text.startsWith('UPDATE users'))).toBe(true);
    expect(queries.some((text) => text.includes('DELETE FROM session'))).toBe(true);
  });

  it('blocks deleting the only active admin without deleting sessions or the user', async () => {
    const { pool, queries } = makePool((text) => {
      if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      return { rowCount: 1 };
    });

    await expect(new PostgresAccountRepository(pool).deleteAccount(userId)).resolves.toBe('last_admin');
    expect(queries).toContain(RBAC_ADMIN_ADVISORY_LOCK_SQL);
    expect(queries.some((text) => text.includes('DELETE FROM session'))).toBe(false);
    expect(queries.some((text) => text.startsWith('DELETE FROM users'))).toBe(false);
  });

  it('deletes a non-admin account and reports not_found when the user is missing', async () => {
    const deletable = makePool((text) => {
      if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: 'other-admin' }] };
      return { rowCount: 1 };
    });
    await expect(new PostgresAccountRepository(deletable.pool).deleteAccount(userId)).resolves.toBe('ok');
    expect(deletable.queries.some((text) => text.includes('DELETE FROM session'))).toBe(true);
    expect(deletable.queries.some((text) =>
      text.startsWith('UPDATE auth_events')
      && text.includes('ip = NULL')
      && text.includes('user_agent = NULL'))).toBe(true);
    expect(deletable.queries.some((text) =>
      text.startsWith('UPDATE admin_audit_events')
      && text.includes("metadata - 'email'")
      && text.includes("'actor'") && text.includes("'target'"))).toBe(true);
    expect(deletable.queries.some((text) =>
      text.startsWith('DELETE FROM mail_outbox') && text.includes('lower(recipient)'))).toBe(true);
    expect(deletable.queries.some((text) => text.startsWith('DELETE FROM users'))).toBe(true);
    const scrubIndex = deletable.queries.findIndex((text) => text.startsWith('UPDATE auth_events'));
    const deleteIndex = deletable.queries.findIndex((text) => text.startsWith('DELETE FROM users'));
    expect(scrubIndex).toBeLessThan(deleteIndex);

    const missing = makePool((text) => {
      if (text.startsWith('SELECT id FROM users')) return { rows: [] };
      if (text.startsWith('DELETE FROM users')) return { rowCount: 0 };
      return { rowCount: 1 };
    });
    await expect(new PostgresAccountRepository(missing.pool).deleteAccount(userId)).resolves.toBe('not_found');
  });
});

describe('PostgresAccountRepository password change sessions', () => {
  it('revokes other sessions in the same transaction and keeps the current session', async () => {
    const { pool, queries } = makePool((text) => {
      if (text.startsWith('UPDATE users')) return { rowCount: 1 };
      return { rowCount: 1 };
    });

    await expect(new PostgresAccountRepository(pool).updatePassword(userId, 'new-hash', 'sid-current'))
      .resolves.toBe(true);
    expect(queries.some((text) => text.startsWith('UPDATE users'))).toBe(true);
    expect(queries.some((text) => text.includes("DELETE FROM session WHERE sess->>'userId' = $1 AND sid <> $2")))
      .toBe(true);
  });

  it('returns not found without revoking sessions when the user is missing', async () => {
    const { pool, queries } = makePool((text) => {
      if (text.startsWith('UPDATE users')) return { rowCount: 0 };
      return { rowCount: 0 };
    });

    await expect(new PostgresAccountRepository(pool).updatePassword(userId, 'new-hash', 'sid-current'))
      .resolves.toBe(false);
    expect(queries.some((text) => text.includes('DELETE FROM session'))).toBe(false);
  });
});
