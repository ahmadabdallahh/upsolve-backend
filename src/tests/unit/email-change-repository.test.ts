import type { Pool, PoolClient } from 'pg';
import { EmailChangeVerificationRepository } from '../../modules/auth/email-change.repository';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const codeHash = 'a'.repeat(64);
const future = new Date(Date.now() + 60_000);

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

describe('EmailChangeVerificationRepository', () => {
  it('honors cooldown even when the recent email-change code was consumed', async () => {
    const { pool, queries } = makePool((text) => {
      if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      if (text.startsWith('SELECT 1 FROM email_verifications')) return { rows: [{ '?column?': 1 }] };
      return { rows: [] };
    });
    const repository = new EmailChangeVerificationRepository(pool);

    await expect(repository.issueEmailChange({
      userId,
      newEmail: 'new@example.com',
      codeHash,
      expiresAt: future,
    })).resolves.toBe(false);

    const cooldownQuery = queries.find((text) => text.startsWith('SELECT 1 FROM email_verifications'));
    expect(cooldownQuery).not.toContain('consumed_at IS NULL');
    expect(queries.some((text) => text.includes('SET pending_email'))).toBe(false);
  });

  it('maps a concurrent unique email conflict to email_in_use', async () => {
    const { pool } = makePool((text) => {
      if (text.startsWith('SELECT pending_email')) {
        return { rows: [{ pending_email: 'new@example.com', email: 'old@example.com' }] };
      }
      if (text.includes('FROM email_verifications ev')) {
        return { rows: [{ id: 'v1', code_hash: codeHash, expires_at: future, attempts: 0 }] };
      }
      if (text.startsWith('UPDATE users')) {
        throw Object.assign(new Error('unique'), { code: '23505' });
      }
      return { rows: [] };
    });
    const repository = new EmailChangeVerificationRepository(pool);

    await expect(repository.confirmEmailChange(userId, codeHash)).resolves.toBe('email_in_use');
  });
});
