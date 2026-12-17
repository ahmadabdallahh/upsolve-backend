export const USER_ROLES = ['user', 'admin', 'coach'] as const;

export type UserRole = (typeof USER_ROLES)[number];

export interface UserAccessState {
  role: UserRole;
  isVerified: boolean;
  deactivatedAt: string | null;
}

export interface RoleLookup {
  findAccessState(userId: string): Promise<UserAccessState | null>;
}

export type RoleBootstrapOutcome = 'promoted' | 'admin_exists' | 'no_candidate';

export interface RoleBootstrapRepository {
  bootstrapInitialAdmin(normalizedEmail: string): Promise<RoleBootstrapOutcome>;
}

export const ADMIN_AUDIT_ACTIONS = [
  'admin_bootstrapped',
  'role_changed',
  'user_deactivated',
  'user_reactivated',
  'user_sessions_revoked',
  'coach_link_assigned',
  'coach_link_unassigned',
] as const;

export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];

export interface AdminAuditEvent {
  id: string;
  actorUserId: string | null;
  targetUserId: string | null;
  action: AdminAuditAction;
  metadata: Record<string, unknown>;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface RequestAuditContext {
  ip: string | null;
  userAgent: string | null;
}
