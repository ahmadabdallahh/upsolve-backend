import type { UserRole } from './rbac.types';

export interface AccessState {
  role: UserRole;
  isVerified: boolean;
  deactivatedAt: string | Date | null;
}

export interface AccessRow {
  role: UserRole;
  is_verified: boolean;
  deactivated_at: string | Date | null;
}

export const ACTIVE_VERIFIED_SQL = (alias: string): string =>
  `${alias}.is_verified = true AND ${alias}.deactivated_at IS NULL`;

export const ELIGIBLE_COACH_SQL = (alias: string): string =>
  `${alias}.role = 'coach' AND ${ACTIVE_VERIFIED_SQL(alias)}`;

export const ELIGIBLE_STUDENT_SQL = (alias: string): string =>
  `${alias}.role = 'user' AND ${ACTIVE_VERIFIED_SQL(alias)}`;

export const ELIGIBLE_COACH_STUDENT_LINK_SQL =
  `${ELIGIBLE_COACH_SQL('c')} AND ${ELIGIBLE_STUDENT_SQL('u')}`;

export function isActiveVerified(access: Pick<AccessState, 'isVerified' | 'deactivatedAt'>): boolean {
  return access.isVerified && access.deactivatedAt === null;
}

export function isCoachAccess(
  access: Pick<AccessState, 'role' | 'isVerified' | 'deactivatedAt'>,
): boolean {
  return access.role === 'coach' && isActiveVerified(access);
}

export function isStudentAccess(
  access: Pick<AccessState, 'role' | 'isVerified' | 'deactivatedAt'>,
): boolean {
  return access.role === 'user' && isActiveVerified(access);
}

export function isRoleAssignmentEligible(
  access: Pick<AccessState, 'isVerified' | 'deactivatedAt'>,
  toRole: UserRole,
): boolean {
  return toRole === 'user' || isActiveVerified(access);
}

export function isLastActiveAdmin(
  activeAdmins: readonly { id: string }[],
  userId: string,
): boolean {
  return activeAdmins.length === 1 && activeAdmins[0]?.id === userId;
}

export function isLastActiveAdminCount(activeAdminCount: number): boolean {
  return activeAdminCount <= 1;
}
