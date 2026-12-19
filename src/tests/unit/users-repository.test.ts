import type { Pool } from 'pg';
import { PostgresUserRepository } from '../../modules/users/users.repository';

const studentId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const coachId = '0f8c7a2e-9d6f-4b3a-b2d1-9d5e6f1a2b3c';

function makePool(handler: (text: string, params?: unknown[]) => unknown) {
  const calls: Array<{ text: string; params?: unknown[] }> = [];
  const pool = {
    query: jest.fn(async (text: string, params?: unknown[]) => {
      calls.push({ text, params });
      return handler(text, params);
    }),
  } as unknown as Pool;
  return { pool, calls };
}

describe('PostgresUserRepository active coaches', () => {
  it('lists only active verified coaches for a student and returns profile summary fields', async () => {
    const { pool, calls } = makePool(() => ({
      rows: [{
        id: coachId,
        username: 'coach_1',
        email: 'private@example.com',
        role: 'coach',
        codeforces_handle: 'coach_cf',
        is_verified: true,
        created_at: '2026-01-02T10:15:00.000Z',
        display_name: 'Coach One',
        bio: 'Helps students',
        links: { github: ' https://github.com/coach ' },
        avatar_key: 'avatar-1.png',
        deactivated_at: null,
        pending_email: 'pending@example.com',
        password_hash: 'stored-hash',
      }],
    }));

    const coaches = await new PostgresUserRepository(pool).listActiveCoachesForStudent(studentId);

    expect(coaches).toEqual([{
      id: coachId,
      username: 'coach_1',
      role: 'coach',
      codeforcesHandle: 'coach_cf',
      isVerified: true,
      createdAt: '2026-01-02T10:15:00.000Z',
      displayName: 'Coach One',
      bio: 'Helps students',
      links: {
        website: null,
        github: 'https://github.com/coach',
        linkedin: null,
        twitter: null,
        codeforces: null,
      },
      avatarUrl: `/api/v1/avatars/${coachId}?v=avatar-1.png`,
    }]);
    expect(coaches[0]).not.toHaveProperty('email');
    expect(coaches[0]).not.toHaveProperty('deactivatedAt');
    expect(calls[0]?.params).toEqual([studentId]);
    expect(calls[0]?.text).toContain("u.role = 'coach'");
    expect(calls[0]?.text).toContain('u.is_verified = true');
    expect(calls[0]?.text).toContain('u.deactivated_at IS NULL');
    expect(calls[0]?.text).toContain('ORDER BY u.username ASC');
  });

  it('derives active coach IDs from the same filtered list', async () => {
    const { pool } = makePool(() => ({
      rows: [{
        id: coachId,
        username: 'coach_1',
        email: 'private@example.com',
        role: 'coach',
        codeforces_handle: null,
        is_verified: true,
        created_at: '2026-01-02T10:15:00.000Z',
      }],
    }));

    await expect(new PostgresUserRepository(pool).listActiveCoachIdsForStudent(studentId))
      .resolves.toEqual([coachId]);
  });
});

describe('PostgresUserRepository avatars', () => {
  it('hides avatar keys for deactivated users', async () => {
    const { pool, calls } = makePool(() => ({ rows: [{ avatar_key: 'avatar-1.png' }] }));
    await expect(new PostgresUserRepository(pool).findAvatarKey(studentId)).resolves.toBe('avatar-1.png');
    expect(calls[0]?.text).toContain('deactivated_at IS NULL');
    expect(calls[0]?.params).toEqual([studentId]);
  });
});
