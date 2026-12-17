import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { isUniqueViolation, withDatabaseError } from '../../database/with-database-error';
import { ConflictError } from '../../utils/application-error';
import type { UserAccount } from '../auth/auth.types';
import { ALIASED_USER_COLUMNS, toUserAccount, USER_COLUMNS, type UserRow } from '../auth/auth.mapper';
import { normalizeUserLinks } from './profile.types';
import type {
  AvatarKeyUpdate,
  AvatarRepository,
  CoachSummary,
  UpdateProfileInput,
  UserRepository,
} from './users.types';

export class PostgresUserRepository implements UserRepository, AvatarRepository {
  constructor(private readonly pool: Pool) {}

  findById(userId: string): Promise<UserAccount | null> {
    return withDatabaseError('user_profile_lookup', async () => {
      const result = await this.pool.query<UserRow>(
        `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`,
        [userId],
      );
      return result.rows[0] ? toUserAccount(result.rows[0]) : null;
    });
  }

  async updateProfile(userId: string, input: UpdateProfileInput): Promise<UserAccount | null> {
    const outcome = await withDatabaseError('user_profile_update', async () => {
      try {
        return await this.pool.query<UserRow>(
          `UPDATE users
           SET username = COALESCE($2, username),
               codeforces_handle = CASE WHEN $3::boolean THEN $4 ELSE codeforces_handle END,
               display_name = CASE WHEN $5::boolean THEN $6 ELSE display_name END,
               bio = CASE WHEN $7::boolean THEN $8 ELSE bio END,
               links = CASE WHEN $9::boolean THEN links || $10::jsonb ELSE links END,
               updated_at = NOW()
           WHERE id = $1
           RETURNING ${USER_COLUMNS}`,
          [
            userId,
            input.username ?? null,
            input.codeforcesHandle !== undefined,
            input.codeforcesHandle ?? null,
            input.displayName !== undefined,
            input.displayName ?? null,
            input.bio !== undefined,
            input.bio ?? null,
            input.links !== undefined,
            JSON.stringify(input.links ?? {}),
          ],
        );
      } catch (error) {
        if (isUniqueViolation(error)) return null;
        throw error;
      }
    });
    if (!outcome) throw new ConflictError('CONFLICT', 'That username is already in use.');
    return outcome.rows[0] ? toUserAccount(outcome.rows[0]) : null;
  }

  isUsernameAvailable(username: string, excludeUserId: string): Promise<boolean> {
    return withDatabaseError('user_username_availability', async () => {
      const result = await this.pool.query(
        'SELECT 1 FROM users WHERE username = $1 AND id <> $2 LIMIT 1',
        [username, excludeUserId],
      );
      return result.rowCount === 0;
    });
  }

  updateAvatarKey(userId: string, avatarKey: string | null): Promise<AvatarKeyUpdate> {
    return withDatabaseError('user_avatar_update', () => inTransaction(this.pool, async (client) => {
      const previous = await client.query<{ avatar_key: string | null }>(
        'SELECT avatar_key FROM users WHERE id = $1 FOR UPDATE',
        [userId],
      );
      if (!previous.rows[0]) return { user: null, previousKey: null };
      const updated = await client.query<UserRow>(
        `UPDATE users SET avatar_key = $2, updated_at = NOW()
         WHERE id = $1
         RETURNING ${USER_COLUMNS}`,
        [userId, avatarKey],
      );
      return {
        user: updated.rows[0] ? toUserAccount(updated.rows[0]) : null,
        previousKey: previous.rows[0].avatar_key,
      };
    }));
  }

  findAvatarKey(userId: string): Promise<string | null> {
    return withDatabaseError('user_avatar_lookup', async () => {
      const result = await this.pool.query<{ avatar_key: string | null }>(
        'SELECT avatar_key FROM users WHERE id = $1',
        [userId],
      );
      return result.rows[0]?.avatar_key ?? null;
    });
  }

  listActiveCoachesForStudent(studentId: string): Promise<CoachSummary[]> {
    return withDatabaseError('student_coaches_list', async () => {
      const result = await this.pool.query<UserRow>(
        `SELECT ${ALIASED_USER_COLUMNS}
         FROM coach_students cs
         JOIN users u ON u.id = cs.coach_id
         WHERE cs.student_id = $1
           AND u.role = 'coach'
           AND u.is_verified = true
           AND u.deactivated_at IS NULL
         ORDER BY u.username ASC`,
        [studentId],
      );
      return result.rows.map((row) => toCoachSummary(toUserAccount(row)));
    });
  }

  async listActiveCoachIdsForStudent(studentId: string): Promise<string[]> {
    const coaches = await this.listActiveCoachesForStudent(studentId);
    return coaches.map((coach) => coach.id);
  }
}

function toCoachSummary(user: UserAccount): CoachSummary {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    codeforcesHandle: user.codeforcesHandle,
    isVerified: user.isVerified,
    createdAt: user.createdAt,
    displayName: user.displayName ?? null,
    bio: user.bio ?? null,
    links: user.links ?? normalizeUserLinks(undefined),
    avatarUrl: user.avatarUrl ?? null,
  };
}
