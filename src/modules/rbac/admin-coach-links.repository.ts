import type { Pool, PoolClient } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import { insertAdminAuditEvent } from './admin-audit.repository';
import type {
  AdminAssignCoachLinkInput,
  AdminAssignCoachLinkOutcome,
  AdminCoachStudentLink,
  AdminCoachStudentsListInput,
  AdminCoachStudentsPage,
  AdminUnassignCoachLinkInput,
  AdminUnassignCoachLinkOutcome,
  CoachLinkRecord,
} from './admin.types';
import {
  ADMIN_USER_COLUMNS_ALIASED,
  mapAdminUser,
  runAdminTransaction,
  toIso,
  type AdminUserRow,
} from './admin.repository.shared';
import { isCoachAccess, isStudentAccess } from './rbac.rules';
import type { UserRole } from './rbac.types';

interface AdminCoachStudentLinkRow extends AdminUserRow {
  coach_role: UserRole;
  coach_is_verified: boolean;
  coach_deactivated_at: Date | string | null;
  link_created_at: Date | string;
  link_created_by: string | null;
}

interface AdminUserAccessRow {
  id: string;
  role: UserRole;
  is_verified: boolean;
  deactivated_at: Date | string | null;
}

interface CoachLinkRow {
  coach_id: string;
  student_id: string;
  created_by: string | null;
  created_at: Date | string;
}

export class PostgresAdminCoachLinksRepository {
  constructor(private readonly pool: Pool) {}

  listCoachStudents(input: AdminCoachStudentsListInput): Promise<AdminCoachStudentsPage | null> {
    return withDatabaseError('admin_coach_students_list', async () => {
      const coach = await this.pool.query<{ id: string }>(
        'SELECT id FROM users WHERE id = $1',
        [input.coachId],
      );
      if (!coach.rows[0]) return null;
      const result = await this.pool.query<AdminCoachStudentLinkRow>(
        `SELECT ${ADMIN_USER_COLUMNS_ALIASED},
           c.role AS coach_role,
           c.is_verified AS coach_is_verified,
           c.deactivated_at AS coach_deactivated_at,
           cs.created_at AS link_created_at,
           cs.created_by AS link_created_by
         FROM coach_students cs
         JOIN users c ON c.id = cs.coach_id
         JOIN users u ON u.id = cs.student_id
         WHERE cs.coach_id = $1
           AND ($2::timestamptz IS NULL OR (u.created_at, u.id) < ($2::timestamptz, $3::uuid))
         ORDER BY u.created_at DESC, u.id DESC
         LIMIT $4`,
        [
          input.coachId,
          input.cursor?.createdAt ?? null,
          input.cursor?.studentId ?? null,
          input.limit + 1,
        ],
      );
      const hasMore = result.rows.length > input.limit;
      const links = result.rows.slice(0, input.limit).map((row): AdminCoachStudentLink => {
        const coachEligible = isCoachAccess({
          role: row.coach_role,
          isVerified: row.coach_is_verified,
          deactivatedAt: row.coach_deactivated_at,
        });
        const studentEligible = isStudentAccess({
          role: row.role,
          isVerified: row.is_verified,
          deactivatedAt: row.deactivated_at,
        });
        return {
          student: mapAdminUser(row),
          eligible: coachEligible && studentEligible,
          createdAt: toIso(row.link_created_at),
          createdBy: row.link_created_by,
        };
      });
      return { links, hasMore };
    });
  }

  assignCoachLink(input: AdminAssignCoachLinkInput): Promise<AdminAssignCoachLinkOutcome> {
    return runAdminTransaction(this.pool, 'admin_coach_link_assign', async (client) => {
      const found = await client.query<AdminUserAccessRow>(
        `SELECT id, role, is_verified, deactivated_at
         FROM users
         WHERE id = ANY($1::uuid[])
         ORDER BY id
         FOR UPDATE`,
        [[input.coachId, input.studentId]],
      );
      const coach = found.rows.find((row) => row.id === input.coachId);
      const student = found.rows.find((row) => row.id === input.studentId);
      if (!coach || !student) return { status: 'not_found' };
      if (input.coachId === input.studentId
        || !isCoachAccess({
          role: coach.role,
          isVerified: coach.is_verified,
          deactivatedAt: coach.deactivated_at,
        })
        || !isStudentAccess({
          role: student.role,
          isVerified: student.is_verified,
          deactivatedAt: student.deactivated_at,
        })) {
        return { status: 'not_eligible' };
      }
      const inserted = await client.query<CoachLinkRow>(
        `INSERT INTO coach_students (coach_id, student_id, created_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (coach_id, student_id) DO NOTHING
         RETURNING coach_id, student_id, created_by, created_at`,
        [input.coachId, input.studentId, input.actorUserId],
      );
      const insertedRow = inserted.rows[0];
      if (insertedRow) {
        const link = mapCoachLink(insertedRow);
        await insertCoachLinkAudit(client, input, 'coach_link_assigned');
        return { status: 'linked', link };
      }
      const existing = await client.query<CoachLinkRow>(
        `SELECT coach_id, student_id, created_by, created_at
         FROM coach_students
         WHERE coach_id = $1 AND student_id = $2`,
        [input.coachId, input.studentId],
      );
      const existingRow = existing.rows[0];
      if (!existingRow) throw new Error('Coach link lookup did not return a row.');
      return { status: 'linked', link: mapCoachLink(existingRow) };
    });
  }

  unassignCoachLink(input: AdminUnassignCoachLinkInput): Promise<AdminUnassignCoachLinkOutcome> {
    return runAdminTransaction(this.pool, 'admin_coach_link_unassign', async (client) => {
      const users = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [[input.coachId, input.studentId]],
      );
      const ids = new Set(users.rows.map((row) => row.id));
      if (!ids.has(input.coachId) || !ids.has(input.studentId)) {
        return { status: 'not_found' };
      }
      const deleted = await client.query(
        'DELETE FROM coach_students WHERE coach_id = $1 AND student_id = $2',
        [input.coachId, input.studentId],
      );
      if ((deleted.rowCount ?? 0) === 0) return { status: 'absent' };
      await insertCoachLinkAudit(client, input, 'coach_link_unassigned');
      return { status: 'removed' };
    });
  }
}

function insertCoachLinkAudit(
  client: PoolClient,
  input: AdminAssignCoachLinkInput | AdminUnassignCoachLinkInput,
  action: 'coach_link_assigned' | 'coach_link_unassigned',
): Promise<void> {
  return insertAdminAuditEvent(client, {
    actorUserId: input.actorUserId,
    targetUserId: input.studentId,
    action,
    metadata: { coachId: input.coachId, studentId: input.studentId },
    ip: input.context.ip,
    userAgent: input.context.userAgent,
  });
}

function mapCoachLink(row: CoachLinkRow): CoachLinkRecord {
  return {
    coachId: row.coach_id,
    studentId: row.student_id,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
  };
}
