import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import type { AnalysisRecord, AnalysisStatus } from '../analysis/analysis.types';
import { toAnalysisRecord, type AnalysisRecordRow } from '../analysis/analysis.mapper';
import { normalizeUserLinks } from '../users/profile.types';
import { insertAdminAuditEvent, PostgresAdminAuditRepository } from './admin-audit.repository';
import type {
  AdminAnalysisListFilter,
  AdminAnalysisSummary,
  AdminAssignCoachLinkInput,
  AdminAssignCoachLinkOutcome,
  AdminAuditListFilter,
  AdminCoachStudentLink,
  AdminCoachStudentsListInput,
  AdminCoachStudentsPage,
  AdminRepository,
  AdminRevokeSessionsInput,
  AdminRevokeSessionsOutcome,
  AdminRoleChangeInput,
  AdminUnassignCoachLinkInput,
  AdminUnassignCoachLinkOutcome,
  AdminUserDetail,
  AdminUserListFilter,
  AdminUserMutationInput,
  AdminUserMutationOutcome,
  AdminUserSummary,
  CoachLinkRecord,
} from './admin.types';
import { RBAC_ADMIN_ADVISORY_LOCK_SQL } from './rbac.constants';
import type { UserRole } from './rbac.types';

const ADMIN_USER_COLUMNS = `id, username, email, role, is_verified, codeforces_handle, created_at,
  display_name, bio, links, avatar_key, deactivated_at`;

const ADMIN_USER_COLUMNS_ALIASED = `u.id, u.username, u.email, u.role, u.is_verified, u.codeforces_handle,
  u.created_at, u.display_name, u.bio, u.links, u.avatar_key, u.deactivated_at`;

interface AdminUserRow {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  is_verified: boolean;
  codeforces_handle: string | null;
  created_at: Date | string;
  display_name: string | null;
  bio: string | null;
  links: unknown;
  avatar_key: string | null;
  deactivated_at: Date | string | null;
}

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

interface AdminAnalysisRow {
  id: string;
  user_id: string;
  codeforces_username: string;
  status: AnalysisStatus;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  owner_username: string;
  owner_email: string;
}

export class PostgresAdminRepository implements AdminRepository {
  private readonly auditRepository: PostgresAdminAuditRepository;

  constructor(private readonly pool: Pool) {
    this.auditRepository = new PostgresAdminAuditRepository(pool);
  }

  listUsers(filter: AdminUserListFilter): Promise<{ users: AdminUserSummary[]; hasMore: boolean }> {
    return withDatabaseError('admin_user_list', async () => {
      const result = await this.pool.query<AdminUserRow>(
        `SELECT ${ADMIN_USER_COLUMNS}
         FROM users
         WHERE ($1::text IS NULL
             OR strpos(lower(username), lower($1::text)) > 0
             OR strpos(lower(email), lower($1::text)) > 0
             OR strpos(lower(COALESCE(codeforces_handle, '')), lower($1::text)) > 0
             OR strpos(lower(COALESCE(display_name, '')), lower($1::text)) > 0)
           AND ($2::text IS NULL OR role = $2::text)
           AND ($3::text IS NULL
             OR ($3::text = 'active' AND deactivated_at IS NULL)
             OR ($3::text = 'deactivated' AND deactivated_at IS NOT NULL))
           AND ($4::timestamptz IS NULL OR (date_trunc('milliseconds', created_at), id)
             < (date_trunc('milliseconds', $4::timestamptz), $5::uuid))
         ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC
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

  changeRole(input: AdminRoleChangeInput): Promise<AdminUserMutationOutcome> {
    return withDatabaseError('admin_role_change', () => inTransaction(
      this.pool,
      async (client): Promise<AdminUserMutationOutcome> => {
        await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
        const found = await client.query<AdminUserRow>(
          `SELECT ${ADMIN_USER_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
          [input.targetUserId],
        );
        const row = found.rows[0];
        if (!row) return { status: 'not_found' };
        if (row.role === input.toRole) {
          return { status: 'unchanged', user: mapAdminUser(row) };
        }
        if ((input.toRole === 'admin' || input.toRole === 'coach')
          && (!row.is_verified || row.deactivated_at !== null)) {
          return { status: 'not_eligible' };
        }
        if (row.role === 'admin' && row.deactivated_at === null && input.toRole !== 'admin') {
          const activeAdmins = await countActiveAdmins(client);
          if (activeAdmins <= 1) return { status: 'last_admin' };
        }
        const updated = await client.query<AdminUserRow>(
          `UPDATE users SET role = $2, updated_at = now()
           WHERE id = $1
           RETURNING ${ADMIN_USER_COLUMNS}`,
          [input.targetUserId, input.toRole],
        );
        const updatedRow = updated.rows[0];
        if (!updatedRow) throw new Error('User update did not return a row.');
        await insertAdminAuditEvent(client, {
          actorUserId: input.actorUserId,
          targetUserId: input.targetUserId,
          action: 'role_changed',
          metadata: { fromRole: row.role, toRole: input.toRole },
          ip: input.context.ip,
          userAgent: input.context.userAgent,
        });
        return { status: 'changed', user: mapAdminUser(updatedRow) };
      },
    ));
  }

  deactivateUser(input: AdminUserMutationInput): Promise<AdminUserMutationOutcome> {
    return withDatabaseError('admin_user_deactivate', () => inTransaction(
      this.pool,
      async (client): Promise<AdminUserMutationOutcome> => {
        await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
        const found = await client.query<AdminUserRow>(
          `SELECT ${ADMIN_USER_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
          [input.targetUserId],
        );
        const row = found.rows[0];
        if (!row) return { status: 'not_found' };
        if (row.deactivated_at !== null) {
          return { status: 'unchanged', user: mapAdminUser(row) };
        }
        if (row.role === 'admin') {
          const activeAdmins = await countActiveAdmins(client);
          if (activeAdmins <= 1) return { status: 'last_admin' };
        }
        const updated = await client.query<AdminUserRow>(
          `UPDATE users SET deactivated_at = now(), updated_at = now()
           WHERE id = $1
           RETURNING ${ADMIN_USER_COLUMNS}`,
          [input.targetUserId],
        );
        const updatedRow = updated.rows[0];
        if (!updatedRow) throw new Error('User deactivate did not return a row.');
        await client.query("DELETE FROM session WHERE sess->>'userId' = $1", [input.targetUserId]);
        await insertAdminAuditEvent(client, {
          actorUserId: input.actorUserId,
          targetUserId: input.targetUserId,
          action: 'user_deactivated',
          metadata: {},
          ip: input.context.ip,
          userAgent: input.context.userAgent,
        });
        return { status: 'changed', user: mapAdminUser(updatedRow) };
      },
    ));
  }

  reactivateUser(input: AdminUserMutationInput): Promise<AdminUserMutationOutcome> {
    return withDatabaseError('admin_user_reactivate', () => inTransaction(
      this.pool,
      async (client): Promise<AdminUserMutationOutcome> => {
        await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
        const found = await client.query<AdminUserRow>(
          `SELECT ${ADMIN_USER_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
          [input.targetUserId],
        );
        const row = found.rows[0];
        if (!row) return { status: 'not_found' };
        if (row.deactivated_at === null) {
          return { status: 'unchanged', user: mapAdminUser(row) };
        }
        const updated = await client.query<AdminUserRow>(
          `UPDATE users SET deactivated_at = NULL, updated_at = now()
           WHERE id = $1
           RETURNING ${ADMIN_USER_COLUMNS}`,
          [input.targetUserId],
        );
        const updatedRow = updated.rows[0];
        if (!updatedRow) throw new Error('User reactivate did not return a row.');
        await insertAdminAuditEvent(client, {
          actorUserId: input.actorUserId,
          targetUserId: input.targetUserId,
          action: 'user_reactivated',
          metadata: {},
          ip: input.context.ip,
          userAgent: input.context.userAgent,
        });
        return { status: 'changed', user: mapAdminUser(updatedRow) };
      },
    ));
  }

  revokeSessions(input: AdminRevokeSessionsInput): Promise<AdminRevokeSessionsOutcome> {
    return withDatabaseError('admin_sessions_revoke', () => inTransaction(
      this.pool,
      async (client): Promise<AdminRevokeSessionsOutcome> => {
        await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
        const user = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE id = $1',
          [input.targetUserId],
        );
        if (!user.rows[0]) return { status: 'not_found' };
        const deleted = await client.query(
          "DELETE FROM session WHERE sess->>'userId' = $1",
          [input.targetUserId],
        );
        const revokedSessions = deleted.rowCount ?? 0;
        await insertAdminAuditEvent(client, {
          actorUserId: input.actorUserId,
          targetUserId: input.targetUserId,
          action: 'user_sessions_revoked',
          metadata: { revokedSessions },
          ip: input.context.ip,
          userAgent: input.context.userAgent,
        });
        return { status: 'revoked', revokedSessions };
      },
    ));
  }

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
           AND ($2::text IS NULL OR (u.username, u.id) > ($2::text, $3::uuid))
         ORDER BY u.username ASC, u.id ASC
         LIMIT $4`,
        [
          input.coachId,
          input.cursor?.username ?? null,
          input.cursor?.studentId ?? null,
          input.limit + 1,
        ],
      );
      const hasMore = result.rows.length > input.limit;
      const links = result.rows.slice(0, input.limit).map((row): AdminCoachStudentLink => {
        const coachEligible = row.coach_role === 'coach'
          && row.coach_is_verified
          && row.coach_deactivated_at === null;
        const studentEligible = row.role === 'user'
          && row.is_verified
          && row.deactivated_at === null;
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
    return withDatabaseError('admin_coach_link_assign', () => inTransaction(
      this.pool,
      async (client): Promise<AdminAssignCoachLinkOutcome> => {
        await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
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
          || coach.role !== 'coach' || !coach.is_verified || coach.deactivated_at !== null
          || student.role !== 'user' || !student.is_verified || student.deactivated_at !== null) {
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
          await insertAdminAuditEvent(client, {
            actorUserId: input.actorUserId,
            targetUserId: input.studentId,
            action: 'coach_link_assigned',
            metadata: { coachId: input.coachId, studentId: input.studentId },
            ip: input.context.ip,
            userAgent: input.context.userAgent,
          });
          return { status: 'linked', link, created: true };
        }
        const existing = await client.query<CoachLinkRow>(
          `SELECT coach_id, student_id, created_by, created_at
           FROM coach_students
           WHERE coach_id = $1 AND student_id = $2`,
          [input.coachId, input.studentId],
        );
        const existingRow = existing.rows[0];
        if (!existingRow) throw new Error('Coach link lookup did not return a row.');
        return { status: 'linked', link: mapCoachLink(existingRow), created: false };
      },
    ));
  }

  unassignCoachLink(input: AdminUnassignCoachLinkInput): Promise<AdminUnassignCoachLinkOutcome> {
    return withDatabaseError('admin_coach_link_unassign', () => inTransaction(
      this.pool,
      async (client): Promise<AdminUnassignCoachLinkOutcome> => {
        await client.query(RBAC_ADMIN_ADVISORY_LOCK_SQL);
        const users = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE id = ANY($1::uuid[])',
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
        await insertAdminAuditEvent(client, {
          actorUserId: input.actorUserId,
          targetUserId: input.studentId,
          action: 'coach_link_unassigned',
          metadata: { coachId: input.coachId, studentId: input.studentId },
          ip: input.context.ip,
          userAgent: input.context.userAgent,
        });
        return { status: 'removed' };
      },
    ));
  }

  listAnalyses(
    filter: AdminAnalysisListFilter,
  ): Promise<{ analyses: AdminAnalysisSummary[]; hasMore: boolean }> {
    return withDatabaseError('admin_analysis_list', async () => {
      const result = await this.pool.query<AdminAnalysisRow>(
        `SELECT a.id, a.user_id, a.codeforces_username, a.status,
           a.started_at, a.completed_at, a.created_at,
           u.username AS owner_username, u.email AS owner_email
         FROM analyses a
         JOIN users u ON u.id = a.user_id
         WHERE ($1::uuid IS NULL OR a.user_id = $1::uuid)
           AND ($2::text IS NULL OR a.status = $2::text)
           AND ($3::timestamptz IS NULL OR (date_trunc('milliseconds', a.created_at), a.id)
             < (date_trunc('milliseconds', $3::timestamptz), $4::uuid))
         ORDER BY date_trunc('milliseconds', a.created_at) DESC, a.id DESC
         LIMIT $5`,
        [
          filter.userId ?? null,
          filter.status ?? null,
          filter.cursor?.createdAt ?? null,
          filter.cursor?.id ?? null,
          filter.limit + 1,
        ],
      );
      const hasMore = result.rows.length > filter.limit;
      const analyses = result.rows.slice(0, filter.limit).map((row): AdminAnalysisSummary => ({
        id: row.id,
        userId: row.user_id,
        owner: {
          id: row.user_id,
          username: row.owner_username,
          email: row.owner_email,
        },
        codeforcesUsername: row.codeforces_username,
        status: row.status,
        startedAt: toNullableIso(row.started_at),
        completedAt: toNullableIso(row.completed_at),
        createdAt: toIso(row.created_at),
      }));
      return { analyses, hasMore };
    });
  }

  findAnalysis(analysisId: string): Promise<AnalysisRecord | null> {
    return withDatabaseError('admin_analysis_lookup', async () => {
      const result = await this.pool.query<AnalysisRecordRow>(
        `SELECT id, user_id, codeforces_username, status, full_content, error_code,
           started_at, completed_at, created_at
         FROM analyses
         WHERE id = $1`,
        [analysisId],
      );
      return result.rows[0] ? toAnalysisRecord(result.rows[0]) : null;
    });
  }

  listAuditEvents(filter: AdminAuditListFilter) {
    return this.auditRepository.list(filter);
  }
}

async function countActiveAdmins(client: PoolClient): Promise<number> {
  const result = await client.query<{ count: number }>(
    "SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin' AND deactivated_at IS NULL",
  );
  return Number(result.rows[0]?.count ?? 0);
}

function mapAdminUser(row: AdminUserRow): AdminUserSummary {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    isVerified: row.is_verified,
    codeforcesHandle: row.codeforces_handle ?? null,
    displayName: row.display_name ?? null,
    bio: row.bio ?? null,
    links: normalizeUserLinks(row.links),
    avatarUrl: row.avatar_key
      ? `/api/v1/avatars/${row.id}?v=${encodeURIComponent(row.avatar_key)}`
      : null,
    deactivatedAt: toNullableIso(row.deactivated_at),
    createdAt: toIso(row.created_at),
  };
}

function mapCoachLink(row: CoachLinkRow): CoachLinkRecord {
  return {
    coachId: row.coach_id,
    studentId: row.student_id,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
  };
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toNullableIso(value: Date | string | null): string | null {
  return value === null ? null : toIso(value);
}
