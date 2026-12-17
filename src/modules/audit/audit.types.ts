export const AUTH_EVENT_TYPES = [
  'signup',
  'login',
  'login_failed',
  'logout',
  'password_changed',
  'email_change_requested',
  'email_changed',
  'account_deactivated',
  'account_reactivated',
  'account_deleted',
] as const;

export type AuthEventType = (typeof AUTH_EVENT_TYPES)[number];

export interface AuditContext {
  ip: string | null;
  userAgent: string | null;
}

export interface AuthAuditEvent {
  id: string;
  event: AuthEventType;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface AuthAuditCursor {
  createdAt: string;
  id: string;
}

export interface AuthAuditRepository {
  record(input: {
    userId: string;
    event: AuthEventType;
    ip: string | null;
    userAgent: string | null;
  }): Promise<void>;
  list(
    userId: string,
    limit: number,
    cursor?: AuthAuditCursor,
  ): Promise<{ events: AuthAuditEvent[]; hasMore: boolean }>;
}
