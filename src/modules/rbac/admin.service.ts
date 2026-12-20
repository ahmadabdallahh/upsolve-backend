import { HttpError, ConflictError, NotFoundError } from '../../utils/application-error';
import {
  buildAnalysisExport,
  buildAnalysisVisualizations,
  parseStoredReport,
  toAnalysisView,
  toHistoryItem,
  type AnalysisExportFormat,
  type AnalysisExportResult,
  type AnalysisVisualizations,
} from '../analysis/analysis-report-access';
import type { AnalysisStatus } from '../analysis/analysis.types';
import type { PasswordHasher } from '../auth/auth.types';
import { assertAccountReauth } from '../users/account.helpers';
import type { ReauthProof } from '../users/account.types';
import type {
  AdminAnalysisStatus,
  AdminAnalysisSummary,
  AdminAnalysisView,
  AdminAuditListFilter,
  AdminCoachStudentLink,
  AdminRepository,
  AdminUserDetail,
  AdminUserListFilter,
  AdminUserMutationOutcome,
  AdminUserSummary,
  AdminUserStatusFilter,
  CoachLinkRecord,
} from './admin.types';
import { decodeIdCursor, decodeStudentCursor, encodeIdCursor, encodeStudentCursor } from './rbac.cursor';
import type { AdminAuditAction, AdminAuditEvent, RequestAuditContext, UserRole } from './rbac.types';

export interface AdminListUsersOptions {
  query?: string;
  role?: UserRole;
  status?: AdminUserStatusFilter;
  limit: number;
  cursor?: string;
}

export interface AdminListCoachStudentsOptions {
  limit: number;
  cursor?: string;
}

export interface AdminListAnalysesOptions {
  userId?: string;
  status?: AnalysisStatus;
  limit: number;
  cursor?: string;
}

export interface AdminListAuditEventsOptions {
  actorUserId?: string;
  targetUserId?: string;
  action?: AdminAuditAction;
  limit: number;
  cursor?: string;
}

export interface AdminCoachStudentsResult {
  coachId: string;
  students: AdminCoachStudentLink[];
  nextCursor: string | null;
}

export interface AdminReauth {
  findAccount(userId: string): Promise<{ passwordHash: string | null } | null>;
  passwords: PasswordHasher;
}

export interface AdminServiceDeps {
  reauth?: AdminReauth;
}

export class AdminService {
  constructor(
    private readonly repository: AdminRepository,
    private readonly deps: AdminServiceDeps = {},
  ) {}

  private async assertReauth(actorUserId: string, proof?: ReauthProof): Promise<void> {
    const reauth = this.deps.reauth;
    if (!reauth) return;
    const account = await reauth.findAccount(actorUserId);
    if (!account) throw new NotFoundError();
    await assertAccountReauth(
      reauth.passwords,
      account.passwordHash,
      proof ?? { recentReauth: false },
      'Re-enter your password or sign in with Google again before changing admin settings.',
    );
  }

  async listUsers(options: AdminListUsersOptions): Promise<{
    users: AdminUserSummary[];
    nextCursor: string | null;
  }> {
    const cursorFilters = {
      query: options.query?.trim() ?? null,
      role: options.role ?? null,
      status: options.status ?? null,
    };
    const cursor = options.cursor
      ? decodeIdCursor(options.cursor, 'The user cursor is invalid.', cursorFilters)
      : undefined;
    const filter: AdminUserListFilter = {
      query: options.query,
      role: options.role,
      status: options.status,
      limit: options.limit,
      cursor,
    };
    const page = await this.repository.listUsers(filter);
    return {
      users: page.users,
      nextCursor: nextCursor(page.hasMore, page.users, (last) =>
        encodeIdCursor({ createdAt: last.createdAt, id: last.id }, cursorFilters)),
    };
  }

  async getUser(userId: string): Promise<AdminUserDetail> {
    const user = await this.repository.findUserDetail(userId);
    if (!user) throw new NotFoundError();
    return user;
  }

  async changeRole(
    actorUserId: string,
    targetUserId: string,
    role: UserRole,
    context: RequestAuditContext,
    proof?: ReauthProof,
  ): Promise<AdminUserSummary> {
    await this.assertReauth(actorUserId, proof);
    const outcome = await this.repository.changeRole({
      actorUserId,
      targetUserId,
      toRole: role,
      context,
    });
    return unwrapUserMutation(outcome);
  }

  async deactivateUser(
    actorUserId: string,
    targetUserId: string,
    context: RequestAuditContext,
    proof?: ReauthProof,
  ): Promise<AdminUserSummary> {
    await this.assertReauth(actorUserId, proof);
    const outcome = await this.repository.deactivateUser({
      actorUserId,
      targetUserId,
      context,
    });
    return unwrapUserMutation(outcome);
  }

  async reactivateUser(
    actorUserId: string,
    targetUserId: string,
    context: RequestAuditContext,
    proof?: ReauthProof,
  ): Promise<AdminUserSummary> {
    await this.assertReauth(actorUserId, proof);
    const outcome = await this.repository.reactivateUser({
      actorUserId,
      targetUserId,
      context,
    });
    return unwrapUserMutation(outcome);
  }

  async revokeSessions(
    actorUserId: string,
    targetUserId: string,
    context: RequestAuditContext,
    proof?: ReauthProof,
  ): Promise<{ userId: string; revokedSessions: number }> {
    await this.assertReauth(actorUserId, proof);
    const outcome = await this.repository.revokeSessions({
      actorUserId,
      targetUserId,
      context,
    });
    if (outcome.status === 'not_found') throw new NotFoundError();
    return { userId: targetUserId, revokedSessions: outcome.revokedSessions };
  }

  async listCoachStudents(
    coachId: string,
    options: AdminListCoachStudentsOptions,
  ): Promise<AdminCoachStudentsResult> {
    const cursorFilters = { coachId };
    const cursor = options.cursor
      ? decodeStudentCursor(options.cursor, 'The student cursor is invalid.', cursorFilters)
      : undefined;
    const page = await this.repository.listCoachStudents({
      coachId,
      limit: options.limit,
      cursor,
    });
    if (!page) throw new NotFoundError();
    return {
      coachId,
      students: page.links,
      nextCursor: nextCursor(page.hasMore, page.links, (last) =>
        encodeStudentCursor({
          createdAt: last.student.createdAt,
          studentId: last.student.id,
        }, cursorFilters)),
    };
  }

  async assignCoachStudent(
    actorUserId: string,
    coachId: string,
    studentId: string,
    context: RequestAuditContext,
    proof?: ReauthProof,
  ): Promise<CoachLinkRecord> {
    await this.assertReauth(actorUserId, proof);
    const outcome = await this.repository.assignCoachLink({
      actorUserId,
      coachId,
      studentId,
      context,
    });
    if (outcome.status === 'not_found') throw new NotFoundError();
    if (outcome.status === 'not_eligible') {
      throw new HttpError(
        422,
        'COACH_LINK_NOT_ELIGIBLE',
        'The coach and student are not eligible for a coaching link.',
      );
    }
    return outcome.link;
  }

  async unassignCoachStudent(
    actorUserId: string,
    coachId: string,
    studentId: string,
    context: RequestAuditContext,
    proof?: ReauthProof,
  ): Promise<void> {
    await this.assertReauth(actorUserId, proof);
    const outcome = await this.repository.unassignCoachLink({
      actorUserId,
      coachId,
      studentId,
      context,
    });
    if (outcome.status === 'not_found') throw new NotFoundError();
  }

  async listAnalyses(options: AdminListAnalysesOptions): Promise<{
    analyses: AdminAnalysisSummary[];
    nextCursor: string | null;
  }> {
    const cursorFilters = {
      userId: options.userId ?? null,
      status: options.status ?? null,
    };
    const cursor = options.cursor
      ? decodeIdCursor(options.cursor, 'The analysis cursor is invalid.', cursorFilters)
      : undefined;
    const page = await this.repository.listAnalyses({
      userId: options.userId,
      status: options.status,
      limit: options.limit,
      cursor,
    });
    return {
      analyses: page.analyses,
      nextCursor: nextCursor(page.hasMore, page.analyses, (last) =>
        encodeIdCursor({ createdAt: last.createdAt, id: last.id }, cursorFilters)),
    };
  }

  async getAnalysis(analysisId: string): Promise<AdminAnalysisView> {
    const analysis = await this.requireAnalysis(analysisId);
    const report = analysis.status === 'completed'
      ? parseStoredReport(analysis.fullContent)
      : null;
    return { ...toAnalysisView(analysis, report), userId: analysis.userId };
  }

  async getAnalysisStatus(analysisId: string): Promise<AdminAnalysisStatus> {
    const analysis = await this.requireAnalysis(analysisId);
    return {
      ...toHistoryItem(analysis),
      userId: analysis.userId,
      errorCode: analysis.errorCode,
    };
  }

  async getAnalysisVisualizations(analysisId: string): Promise<AnalysisVisualizations> {
    const analysis = await this.requireAnalysis(analysisId);
    if (analysis.status !== 'completed') throw notCompleted();
    return buildAnalysisVisualizations(analysisId, parseStoredReport(analysis.fullContent));
  }

  async exportAnalysis(
    analysisId: string,
    format: AnalysisExportFormat,
  ): Promise<AnalysisExportResult> {
    const analysis = await this.requireAnalysis(analysisId);
    if (analysis.status !== 'completed') throw notCompleted();
    return buildAnalysisExport(analysisId, format, parseStoredReport(analysis.fullContent));
  }

  async listAuditEvents(options: AdminListAuditEventsOptions): Promise<{
    events: AdminAuditEvent[];
    nextCursor: string | null;
  }> {
    const cursorFilters = {
      actorUserId: options.actorUserId ?? null,
      targetUserId: options.targetUserId ?? null,
      action: options.action ?? null,
    };
    const cursor = options.cursor
      ? decodeIdCursor(options.cursor, 'The audit cursor is invalid.', cursorFilters)
      : undefined;
    const filter: AdminAuditListFilter = {
      actorUserId: options.actorUserId,
      targetUserId: options.targetUserId,
      action: options.action,
      limit: options.limit,
      cursor,
    };
    const page = await this.repository.listAuditEvents(filter);
    return {
      events: page.events,
      nextCursor: nextCursor(page.hasMore, page.events, (last) =>
        encodeIdCursor({ createdAt: last.createdAt, id: last.id }, cursorFilters)),
    };
  }

  private async requireAnalysis(analysisId: string) {
    const analysis = await this.repository.findAnalysis(analysisId);
    if (!analysis) throw new NotFoundError();
    return analysis;
  }
}

function nextCursor<T>(
  hasMore: boolean,
  items: T[],
  encode: (last: T) => string,
): string | null {
  const last = items.at(-1);
  return hasMore && last ? encode(last) : null;
}

function unwrapUserMutation(outcome: AdminUserMutationOutcome): AdminUserSummary {
  if (outcome.status === 'not_found') throw new NotFoundError();
  if (outcome.status === 'last_admin') {
    throw new ConflictError('LAST_ADMIN_REQUIRED', 'At least one active admin is required.');
  }
  if (outcome.status === 'not_eligible') {
    throw new HttpError(
      422,
      'ROLE_NOT_ELIGIBLE',
      'The target user is not eligible for the requested role.',
    );
  }
  return outcome.user;
}

function notCompleted(): HttpError {
  return new HttpError(409, 'ANALYSIS_NOT_COMPLETED', 'The analysis is not complete.');
}
