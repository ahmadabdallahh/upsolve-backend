import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import { normalizeUserLinks } from '../users/profile.types';
import type {
  CoachRepository,
  CoachStudentProfile,
  StudentUsernameCursor,
} from './coach.types';
import type { UserRole } from './rbac.types';

interface CoachStudentRow {
  id: string;
  username: string;
  role: UserRole;
  codeforces_handle: string | null;
  is_verified: boolean;
  created_at: Date | string;
  display_name: string | null;
  bio: string | null;
  links: unknown;
  avatar_key: string | null;
}

const ELIGIBLE_COACH_STUDENT_WHERE = `c.role = 'coach' AND c.is_verified = true AND c.deactivated_at IS NULL
  AND u.role = 'user' AND u.is_verified = true AND u.deactivated_at IS NULL`;

export class PostgresCoachRepository implements CoachRepository {
  constructor(private readonly pool: Pool) {}

  listEligibleStudents(
    coachId: string,
    limit: number,
    cursor?: StudentUsernameCursor,
  ): Promise<{ students: CoachStudentProfile[]; hasMore: boolean }> {
    return withDatabaseError('coach_students_list', async () => {
      const result = await this.pool.query<CoachStudentRow>(
        `SELECT u.id, u.username, u.role, u.codeforces_handle, u.is_verified,
           u.created_at, u.display_name, u.bio, u.links, u.avatar_key
         FROM coach_students cs
         JOIN users c ON c.id = cs.coach_id
         JOIN users u ON u.id = cs.student_id
         WHERE cs.coach_id = $1
           AND ${ELIGIBLE_COACH_STUDENT_WHERE}
           AND ($2::text IS NULL OR (u.username, u.id) > ($2::text, $3::uuid))
         ORDER BY u.username ASC, u.id ASC
         LIMIT $4`,
        [
          coachId,
          cursor?.username ?? null,
          cursor?.studentId ?? null,
          limit + 1,
        ],
      );
      const hasMore = result.rows.length > limit;
      return {
        students: result.rows.slice(0, limit).map(mapCoachStudent),
        hasMore,
      };
    });
  }

  findEligibleStudent(coachId: string, studentId: string): Promise<CoachStudentProfile | null> {
    return withDatabaseError('coach_student_lookup', async () => {
      const result = await this.pool.query<CoachStudentRow>(
        `SELECT u.id, u.username, u.role, u.codeforces_handle, u.is_verified,
           u.created_at, u.display_name, u.bio, u.links, u.avatar_key
         FROM coach_students cs
         JOIN users c ON c.id = cs.coach_id
         JOIN users u ON u.id = cs.student_id
         WHERE cs.coach_id = $1 AND cs.student_id = $2
           AND ${ELIGIBLE_COACH_STUDENT_WHERE}
         LIMIT 1`,
        [coachId, studentId],
      );
      return result.rows[0] ? mapCoachStudent(result.rows[0]) : null;
    });
  }
}

function mapCoachStudent(row: CoachStudentRow): CoachStudentProfile {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    codeforcesHandle: row.codeforces_handle ?? null,
    isVerified: row.is_verified,
    createdAt: toIso(row.created_at),
    displayName: row.display_name ?? null,
    bio: row.bio ?? null,
    links: normalizeUserLinks(row.links),
    avatarUrl: row.avatar_key
      ? `/api/v1/avatars/${row.id}?v=${encodeURIComponent(row.avatar_key)}`
      : null,
  };
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
