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
});
