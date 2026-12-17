import { HttpError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import type {
  AuditContext,
  AuthAuditCursor,
  AuthAuditEvent,
  AuthAuditReader,
  AuthAuditRecorder,
  AuthAuditRepository,
  AuthEventType,
} from './audit.types';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class AuthAuditService implements AuthAuditRecorder, AuthAuditReader {
  constructor(private readonly repository: AuthAuditRepository) {}

  async record(userId: string | null, event: AuthEventType, context?: AuditContext): Promise<void> {
    try {
      await this.repository.record({
        userId,
        event,
        ip: context?.ip ?? null,
        userAgent: context?.userAgent ?? null,
      });
    } catch (error: unknown) {
      logger.error('auth.audit_record_failed', {
        authEvent: event,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  async list(
    userId: string,
    limit: number,
    cursor?: string,
  ): Promise<{ events: AuthAuditEvent[]; nextCursor: string | null }> {
    const decoded = cursor ? decodeCursor(cursor) : undefined;
    const result = await this.repository.list(userId, limit, decoded);
    const last = result.events[result.events.length - 1];
    return {
      events: result.events,
      nextCursor: result.hasMore && last ? encodeCursor(last) : null,
    };
  }
}

function encodeCursor(event: AuthAuditEvent): string {
  return Buffer.from(`${event.createdAt}|${event.id}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): AuthAuditCursor {
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  const separator = decoded.indexOf('|');
  if (separator <= 0) throw invalidCursor();
  const createdAt = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  if (
    !UUID_PATTERN.test(id)
    || Number.isNaN(Date.parse(createdAt))
    || new Date(createdAt).toISOString() !== createdAt
  ) {
    throw invalidCursor();
  }
  return { createdAt, id };
}

function invalidCursor(): HttpError {
  return new HttpError(422, 'VALIDATION_ERROR', 'The activity cursor is invalid.');
}
