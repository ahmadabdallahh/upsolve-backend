import type { Pool } from 'pg';
import type { AnalysisRecord } from '../analysis/analysis.types';
import type {
  AdminAnalysisListFilter,
  AdminAnalysisSummary,
  AdminAssignCoachLinkInput,
  AdminAssignCoachLinkOutcome,
  AdminAuditListFilter,
  AdminAuditListResult,
  AdminAuditRepository,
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
} from './admin.types';
import { PostgresAdminAnalysesRepository } from './admin-analyses.repository';
import { PostgresAdminCoachLinksRepository } from './admin-coach-links.repository';
import { PostgresAdminUserMutationsRepository } from './admin-user-mutations.repository';
import { PostgresAdminUsersRepository } from './admin-users.repository';

export class PostgresAdminRepository implements AdminRepository {
  private readonly users: PostgresAdminUsersRepository;
  private readonly userMutations: PostgresAdminUserMutationsRepository;
  private readonly coachLinks: PostgresAdminCoachLinksRepository;
  private readonly analyses: PostgresAdminAnalysesRepository;

  constructor(
    pool: Pool,
    private readonly auditRepository: AdminAuditRepository,
  ) {
    this.users = new PostgresAdminUsersRepository(pool);
    this.userMutations = new PostgresAdminUserMutationsRepository(pool);
    this.coachLinks = new PostgresAdminCoachLinksRepository(pool);
    this.analyses = new PostgresAdminAnalysesRepository(pool);
  }

  listUsers(filter: AdminUserListFilter): Promise<{ users: AdminUserSummary[]; hasMore: boolean }> {
    return this.users.listUsers(filter);
  }

  findUserDetail(userId: string): Promise<AdminUserDetail | null> {
    return this.users.findUserDetail(userId);
  }

  changeRole(input: AdminRoleChangeInput): Promise<AdminUserMutationOutcome> {
    return this.userMutations.changeRole(input);
  }

  deactivateUser(input: AdminUserMutationInput): Promise<AdminUserMutationOutcome> {
    return this.userMutations.deactivateUser(input);
  }

  reactivateUser(input: AdminUserMutationInput): Promise<AdminUserMutationOutcome> {
    return this.userMutations.reactivateUser(input);
  }

  revokeSessions(input: AdminRevokeSessionsInput): Promise<AdminRevokeSessionsOutcome> {
    return this.userMutations.revokeSessions(input);
  }

  listCoachStudents(input: AdminCoachStudentsListInput): Promise<AdminCoachStudentsPage | null> {
    return this.coachLinks.listCoachStudents(input);
  }

  assignCoachLink(input: AdminAssignCoachLinkInput): Promise<AdminAssignCoachLinkOutcome> {
    return this.coachLinks.assignCoachLink(input);
  }

  unassignCoachLink(input: AdminUnassignCoachLinkInput): Promise<AdminUnassignCoachLinkOutcome> {
    return this.coachLinks.unassignCoachLink(input);
  }

  listAnalyses(
    filter: AdminAnalysisListFilter,
  ): Promise<{ analyses: AdminAnalysisSummary[]; hasMore: boolean }> {
    return this.analyses.listAnalyses(filter);
  }

  findAnalysis(analysisId: string): Promise<AnalysisRecord | null> {
    return this.analyses.findAnalysis(analysisId);
  }

  listAuditEvents(filter: AdminAuditListFilter): Promise<AdminAuditListResult> {
    return this.auditRepository.list(filter);
  }
}
