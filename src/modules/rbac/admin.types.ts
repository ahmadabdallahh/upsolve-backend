import type { AnalysisRecord, AnalysisStatus } from '../analysis/analysis.types';
import type { AnalysisView } from '../analysis/analysis-report-access';
import type { UserLinks } from '../users/profile.types';
import type { AdminAuditAction, AdminAuditEvent, RequestAuditContext, UserRole } from './rbac.types';
import type { IdCursor } from './rbac.cursor';
import type { StudentUsernameCursor } from './coach.types';

export type AdminUserStatusFilter = 'active' | 'deactivated';

export interface AdminUserSummary {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  isVerified: boolean;
  codeforcesHandle: string | null;
  displayName: string | null;
  bio: string | null;
  links: UserLinks;
  avatarUrl: string | null;
  deactivatedAt: string | null;
  createdAt: string;
}

export interface AdminCoachLinks {
  students: AdminUserSummary[];
  coaches: AdminUserSummary[];
}

export interface AdminUserDetail extends AdminUserSummary {
  coachLinks: AdminCoachLinks;
}

export interface AdminUserListFilter {
  query?: string;
  role?: UserRole;
  status?: AdminUserStatusFilter;
  limit: number;
  cursor?: IdCursor;
}

export interface AdminActorContextInput {
  actorUserId: string;
  context: RequestAuditContext;
}

export interface AdminUserMutationInput extends AdminActorContextInput {
  targetUserId: string;
}

export interface AdminRoleChangeInput extends AdminUserMutationInput {
  toRole: UserRole;
}

export type AdminUserMutationOutcome =
  | { status: 'not_found' }
  | { status: 'last_admin' }
  | { status: 'not_eligible' }
  | { status: 'unchanged'; user: AdminUserSummary }
  | { status: 'changed'; user: AdminUserSummary };

export interface AdminRevokeSessionsInput extends AdminUserMutationInput {}

export type AdminRevokeSessionsOutcome =
  | { status: 'not_found' }
  | { status: 'revoked'; revokedSessions: number };

export interface CoachLinkRecord {
  coachId: string;
  studentId: string;
  createdBy: string | null;
  createdAt: string;
}

export interface AdminCoachStudentLink {
  student: AdminUserSummary;
  eligible: boolean;
  createdAt: string;
  createdBy: string | null;
}

export interface AdminCoachStudentsListInput {
  coachId: string;
  limit: number;
  cursor?: StudentUsernameCursor;
}

export interface AdminCoachStudentsPage {
  links: AdminCoachStudentLink[];
  hasMore: boolean;
}

export interface AdminCoachLinkMutationInput extends AdminActorContextInput {
  coachId: string;
  studentId: string;
}

export interface AdminAssignCoachLinkInput extends AdminCoachLinkMutationInput {}

export type AdminAssignCoachLinkOutcome =
  | { status: 'not_found' }
  | { status: 'not_eligible' }
  | { status: 'linked'; link: CoachLinkRecord };

export interface AdminUnassignCoachLinkInput extends AdminCoachLinkMutationInput {}

export type AdminUnassignCoachLinkOutcome =
  | { status: 'not_found' }
  | { status: 'absent' }
  | { status: 'removed' };

export interface AdminAnalysisOwner {
  id: string;
  username: string;
  email: string;
}

export interface AdminAnalysisSummary {
  id: string;
  userId: string;
  owner: AdminAnalysisOwner;
  codeforcesUsername: string;
  status: AnalysisStatus;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface AdminAnalysisListFilter {
  userId?: string;
  status?: AnalysisStatus;
  limit: number;
  cursor?: IdCursor;
}

export type AdminAnalysisView = AnalysisView & { userId: string };

export interface AdminAnalysisStatus {
  id: string;
  userId: string;
  codeforcesUsername: string;
  status: AnalysisStatus;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  errorCode: string | null;
}

export interface AdminAuditInsertInput {
  actorUserId: string | null;
  targetUserId: string | null;
  action: AdminAuditAction;
  metadata: Record<string, unknown>;
  ip: string | null;
  userAgent: string | null;
}

export interface AdminAuditListFilter {
  actorUserId?: string;
  targetUserId?: string;
  action?: AdminAuditAction;
  limit: number;
  cursor?: IdCursor;
}

export interface AdminAuditListResult {
  events: AdminAuditEvent[];
  hasMore: boolean;
}

export interface AdminAuditRepository {
  list(filter: AdminAuditListFilter): Promise<AdminAuditListResult>;
}

export interface AdminRepository {
  listUsers(filter: AdminUserListFilter): Promise<{ users: AdminUserSummary[]; hasMore: boolean }>;
  findUserDetail(userId: string): Promise<AdminUserDetail | null>;
  changeRole(input: AdminRoleChangeInput): Promise<AdminUserMutationOutcome>;
  deactivateUser(input: AdminUserMutationInput): Promise<AdminUserMutationOutcome>;
  reactivateUser(input: AdminUserMutationInput): Promise<AdminUserMutationOutcome>;
  revokeSessions(input: AdminRevokeSessionsInput): Promise<AdminRevokeSessionsOutcome>;
  listCoachStudents(input: AdminCoachStudentsListInput): Promise<AdminCoachStudentsPage | null>;
  assignCoachLink(input: AdminAssignCoachLinkInput): Promise<AdminAssignCoachLinkOutcome>;
  unassignCoachLink(input: AdminUnassignCoachLinkInput): Promise<AdminUnassignCoachLinkOutcome>;
  listAnalyses(
    filter: AdminAnalysisListFilter,
  ): Promise<{ analyses: AdminAnalysisSummary[]; hasMore: boolean }>;
  findAnalysis(analysisId: string): Promise<AnalysisRecord | null>;
  listAuditEvents(filter: AdminAuditListFilter): Promise<AdminAuditListResult>;
}
