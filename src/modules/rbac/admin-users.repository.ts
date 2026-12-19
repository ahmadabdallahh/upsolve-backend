import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import type {
  AdminUserDetail,
  AdminUserListFilter,
  AdminUserSummary,
} from './admin.types';
import {
  ADMIN_USER_COLUMNS,
  ADMIN_USER_COLUMNS_ALIASED,
  mapAdminUser,
  type AdminUserRow,
} from './admin.repository.shared';

export class PostgresAdminUsersRepository {
  constructor(private readonly pool: Pool) {}

  listUsers(filter: AdminUserListFilter): Promise<{ users: AdminUserSummary[]; hasMore: boolean }> {
    return withDatabaseError('admin_user_list', async () => {
      const result = await this.pool.query<AdminUserRow>(
        `SELECT ${ADMIN_USER_COLUMNS}
         FROM users
         WHERE ($1::text IS NULL
             OR lower(username) LIKE lower($1::text) || '%'
             OR lower(email) LIKE lower($1::text) || '%'
             OR lower(COALESCE(codeforces_handle, '')) LIKE lower($1::text) || '%'
             OR lower(COALESCE(display_name, '')) LIKE lower($1::text) || '%')
           AND ($2::text IS NULL OR role = $2::text)
           AND ($3::text IS NULL
             OR ($3::text = 'active' AND deactivated_at IS NULL)
             OR ($3::text = 'deactivated' AND deactivated_at IS NOT NULL))
           AND ($4::timestamptz IS NULL OR (created_at, id)
             < ($4::timestamptz, $5::uuid))
         ORDER BY created_at DESC, id DESC
         LIMIT $6`,
        [
          filter.query ?? null,
          filter.role ?? null,
          filter.status ?? null,
          filter.cursor?.createdAt ?? null,
          filter.cursor?.id ?? null,
          filter.limit + 1,
        ],
      );
      const hasMore = result.rows.length > filter.limit;
      return {
        users: result.rows.slice(0, filter.limit).map(mapAdminUser),
        hasMore,
      };
    });
  }

  findUserDetail(userId: string): Promise<AdminUserDetail | null> {
    return withDatabaseError('admin_user_detail', async () => {
      const result = await this.pool.query<AdminUserRow>(
        `SELECT ${ADMIN_USER_COLUMNS} FROM users WHERE id = $1`,
        [userId],
      );
      const row = result.rows[0];
      if (!row) return null;
      const [students, coaches] = await Promise.all([
        this.pool.query<AdminUserRow>(
          `SELECT ${ADMIN_USER_COLUMNS_ALIASED}
           FROM coach_students cs
           JOIN users u ON u.id = cs.student_id
           WHERE cs.coach_id = $1
           ORDER BY u.username ASC, u.id ASC`,
          [userId],
        ),
        this.pool.query<AdminUserRow>(
          `SELECT ${ADMIN_USER_COLUMNS_ALIASED}
           FROM coach_students cs
           JOIN users u ON u.id = cs.coach_id
           WHERE cs.student_id = $1
           ORDER BY u.username ASC, u.id ASC`,
          [userId],
        ),
      ]);
      return {
        ...mapAdminUser(row),
        coachLinks: {
          students: students.rows.map(mapAdminUser),
          coaches: coaches.rows.map(mapAdminUser),
        },
      };
    });
  }
}
