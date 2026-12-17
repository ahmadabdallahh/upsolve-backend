import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import { toBasicUserProfile } from '../users/profile.types';
import type {
  CoachRepository,
  CoachStudentProfile,
  StudentUsernameCursor,
} from './coach.types';
import { ELIGIBLE_COACH_STUDENT_LINK_SQL } from './rbac.rules';

const ELIGIBLE_COACH_STUDENT_WHERE = ELIGIBLE_COACH_STUDENT_LINK_SQL;

export class PostgresCoachRepository implements CoachRepository {
  constructor(private readonly pool: Pool) {}

  listEligibleStudents(
    coachId: string,
    limit: number,
    cursor?: StudentUsernameCursor,
  ): Promise<{ students: CoachStudentProfile[]; hasMore: boolean }> {
    return withDatabaseError('coach_students_list', async () => {
      const result = await this.pool.query<CoachStudentProfileRow>(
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
        students: result.rows.slice(0, limit).map(toBasicUserProfile),
        hasMore,
      };
    });
  }

  findEligibleStudent(coachId: string, studentId: string): Promise<CoachStudentProfile | null> {
    return withDatabaseError('coach_student_lookup', async () => {
      const result = await this.pool.query<CoachStudentProfileRow>(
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
      return result.rows[0] ? toBasicUserProfile(result.rows[0]) : null;
    });
  }
}

type CoachStudentProfileRow = Parameters<typeof toBasicUserProfile>[0];
