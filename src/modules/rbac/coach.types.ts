import type { UserRole } from './rbac.types';
import type { UserLinks } from '../users/profile.types';

export interface CoachStudentProfile {
  id: string;
  username: string;
  role: UserRole;
  codeforcesHandle: string | null;
  isVerified: boolean;
  createdAt: string;
  displayName: string | null;
  bio: string | null;
  links: UserLinks;
  avatarUrl: string | null;
}

export interface StudentUsernameCursor {
  username: string;
  studentId: string;
}

export interface CoachRepository {
  listEligibleStudents(
    coachId: string,
    limit: number,
    cursor?: StudentUsernameCursor,
  ): Promise<{ students: CoachStudentProfile[]; hasMore: boolean }>;
  findEligibleStudent(coachId: string, studentId: string): Promise<CoachStudentProfile | null>;
}
