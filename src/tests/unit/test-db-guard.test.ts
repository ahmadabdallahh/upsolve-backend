const guard = require('../../../scripts/test-db-guards.cjs') as {
  isLocalUrl(value: string): boolean;
  resolveTestDatabaseUrl(env?: Record<string, string | undefined>): string;
};

describe('test:db database URL guard', () => {
  const remote = 'postgresql://u:p@aws-0-eu-west-1.pooler.supabase.com:5432/postgres';
  const local = 'postgresql://postgres:postgres@localhost:5432/upsolve_test';

  it('recognizes local URLs including libpq host overrides', () => {
    expect(guard.isLocalUrl(local)).toBe(true);
    expect(guard.isLocalUrl('postgresql://u:p@localhost:5432/app?host=db.example.com')).toBe(false);
    expect(guard.isLocalUrl('postgresql://u:p@db.example.com:5432/app?host=localhost')).toBe(false);
    expect(guard.isLocalUrl('not-a-url')).toBe(false);
  });

  it('guards explicit PG_TEST_DATABASE_URL as well as the DATABASE_URL fallback', () => {
    expect(guard.resolveTestDatabaseUrl({ PG_TEST_DATABASE_URL: local })).toBe(local);
    expect(() => guard.resolveTestDatabaseUrl({ PG_TEST_DATABASE_URL: remote }))
      .toThrow('Refusing to use non-local database URL');
    expect(() => guard.resolveTestDatabaseUrl({ DATABASE_URL: remote }))
      .toThrow('Refusing to use non-local database URL');
    expect(guard.resolveTestDatabaseUrl({ PG_TEST_DATABASE_URL: remote, TEST_DB_ALLOW_REMOTE: 'true' }))
      .toBe(remote);
    expect(guard.resolveTestDatabaseUrl({ DATABASE_URL: remote, TEST_DB_ALLOW_REMOTE: 'yes' }))
      .toBe(remote);
    expect(() => guard.resolveTestDatabaseUrl({})).toThrow('Set PG_TEST_DATABASE_URL');
  });
});
