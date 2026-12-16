import type { Pool } from 'pg';
import { isUniqueViolation, withDatabaseError } from '../../database/with-database-error';
import { ConflictError } from '../../utils/application-error';
import type { UserAccount } from '../auth/auth.types';
import { toUserAccount, type UserRow } from '../auth/auth.mapper';
import type { UpdateProfileInput, UserRepository } from './users.types';

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  findById(userId: string): Promise<UserAccount | null> {
    return withDatabaseError('user_profile_lookup', async () => {
      const result = await this.pool.query<UserRow>(
        `SELECT id, username, email, codeforces_handle, is_verified, created_at
         FROM users WHERE id = $1`,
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
               updated_at = NOW()
           WHERE id = $1
           RETURNING id, username, email, codeforces_handle, is_verified, created_at`,
          [
            userId,
            input.username ?? null,
            input.codeforcesHandle !== undefined,
            input.codeforcesHandle ?? null,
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
}
