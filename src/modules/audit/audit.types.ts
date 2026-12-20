export const AUTH_EVENT_TYPES = [
  'signup',
  'login',
  'login_failed',
  'account_locked',
  'logout',
  'password_changed',
  'password_reset',
  'email_change_requested',
  'email_changed',
  'google_linked',
  'google_unlinked',
  'account_deactivated',
  'account_reactivated',
  'account_deleted',
  'two_factor_enabled',
  'two_factor_disabled',
  'ai_key_saved',
  'ai_key_deleted',
  'ai_preference_updated',
  'data_exported',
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

export interface AuthAuditRecorder {
  record(userId: string | null, event: AuthEventType, context?: AuditContext): Promise<void>;
}

export interface AuthAuditReader {
  list(
    userId: string,
    limit: number,
    cursor?: string,
  ): Promise<{ events: AuthAuditEvent[]; nextCursor: string | null }>;
}

export interface AuthAuditRepository {
  record(input: {
    userId: string | null;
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
