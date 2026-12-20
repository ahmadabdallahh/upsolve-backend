import type { Pool } from 'pg';
import { PostgresAuthRepository } from '../../modules/auth/auth.repository';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const jti = 'd1d2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';

function createRepository(
  handler: (text: string, values: unknown[]) => { rows?: unknown[]; rowCount?: number } = () => ({}),
) {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const pool = {
    query: jest.fn(async (text: string, values: unknown[] = []) => {
      calls.push({ text, values });
      const result = handler(text, values);
      return { rows: result.rows ?? [], rowCount: result.rowCount ?? result.rows?.length ?? 0 };
    }),
  } as unknown as Pool;
  return { repository: new PostgresAuthRepository(pool), calls };
}

describe('PostgresAuthRepository audit fixes', () => {
  it('persists, checks, and atomically consumes single-use two-factor challenges', async () => {
    const { repository, calls } = createRepository((text) => {
      if (text.includes('UPDATE two_factor_challenges') || text.includes('SELECT 1 FROM two_factor_challenges')) {
        return { rowCount: 1 };
      }
      return {};
    });
    const expiresAt = new Date('2026-01-03T10:20:00.000Z');
    await repository.createTwoFactorChallenge({
      jti,
      userId,
      email: 'coder@example.com',
      expiresAt,
    });
    await expect(repository.consumeTwoFactorChallenge({
      jti,
      userId,
      email: 'coder@example.com',
    })).resolves.toBe(true);
    await expect(repository.hasActiveTwoFactorChallenge({
      jti,
      userId,
      email: 'coder@example.com',
    })).resolves.toBe(true);

    const insert = calls.find((call) => call.text.includes('INSERT INTO two_factor_challenges'));
    expect(insert?.text).toContain('jti, user_id, email, expires_at');
    expect(insert?.values).toEqual([jti, userId, 'coder@example.com', expiresAt]);
    const consume = calls.find((call) => call.text.includes('UPDATE two_factor_challenges'));
    expect(consume?.text).toContain('consumed_at IS NULL AND expires_at > now()');
    expect(consume?.text).toContain('RETURNING jti');
    expect(consume?.values).toEqual([jti, userId, 'coder@example.com']);
    const lookup = calls.find((call) => call.text.includes('SELECT 1 FROM two_factor_challenges'));
    expect(lookup?.text).toContain('consumed_at IS NULL AND expires_at > now()');
  });

  it('does not let local reactivation clear admin deactivation and maps the flag', async () => {
    const { repository, calls } = createRepository((text) => {
      if (text.includes('FROM users') && text.includes('password_hash')) {
        return {
          rows: [{
            id: userId,
            username: 'coder_17',
            email: 'coder@example.com',
            role: 'user',
            is_verified: true,
            created_at: '2026-01-03T10:15:00.000Z',
            codeforces_handle: null,
            display_name: null,
            bio: null,
            links: {},
            avatar_key: null,
            deactivated_at: '2026-01-04T00:00:00.000Z',
            two_factor_enabled: false,
            password_hash: 'stored-hash',
            deactivated_by_admin: true,
          }],
        };
      }
      if (text.startsWith('UPDATE users')) return { rowCount: 1 };
      return {};
    });

    const account = await repository.findByIdentifier('coder@example.com');
    expect(account).toMatchObject({ id: userId, deactivatedByAdmin: true, passwordHash: 'stored-hash' });
    await expect(repository.reactivateAccount(userId)).resolves.toBe(true);
    const reactivate = calls.find((call) => call.text.startsWith('UPDATE users'));
    expect(reactivate?.text).toContain('deactivated_at IS NOT NULL AND deactivated_by_admin = false');
    expect(reactivate?.values).toEqual([userId]);
  });
});

describe('PostgresAuthRepository email index usage', () => {
  it('queries lower(email) so the functional unique index is usable', async () => {
    const { repository, calls } = createRepository(() => ({ rows: [] }));
    await repository.findByIdentifier('Customer@Example.com');
    await repository.findByEmail('Customer@Example.com');

    expect(calls[0]?.text).toContain('lower(email) = lower($1)');
    expect(calls[1]?.text).toContain('lower(email) = lower($1)');
  });

  it('records progressive failed-login lockouts and clears them', async () => {
    const now = new Date('2026-01-03T10:00:00.000Z');
    const { repository, calls } = createRepository((text) => {
      if (text.includes('UPDATE users') && text.includes('failed_login_attempts = failed_login_attempts + 1')) {
        return { rows: [{ failed_login_attempts: 25, locked_until: '2026-01-04T10:00:00.000Z' }] };
      }
      return { rowCount: 1 };
    });
    await expect(repository.recordLoginFailure(userId, now)).resolves.toEqual({
      failedAttempts: 25,
      lockedUntil: '2026-01-04T10:00:00.000Z',
      lockoutTriggered: true,
    });
    const update = calls.find((call) => call.text.includes('failed_login_attempts = failed_login_attempts + 1'));
    expect(update?.text).toContain("interval '1 minute'");
    expect(update?.text).toContain("interval '15 minutes'");
    expect(update?.text).toContain("interval '24 hours'");
    expect(update?.values).toEqual([userId, now.toISOString()]);
    await repository.clearLoginFailures(userId);
    expect(calls.some((call) => call.text.includes('failed_login_attempts = 0'))).toBe(true);
  });
});
