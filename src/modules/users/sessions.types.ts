import type { AuditContext } from '../audit/audit.types';

export interface UserSession {
  id: string;
  current: boolean;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
}

export interface SessionTracker {
  touch(sessionId: string, userId: string, context: AuditContext): Promise<void>;
}

export interface SessionRepository extends SessionTracker {
  list(userId: string, currentSessionId: string): Promise<UserSession[]>;
  revokeOthers(userId: string, currentSessionId: string): Promise<number>;
  revokeOne(userId: string, sessionId: string): Promise<boolean>;
}
