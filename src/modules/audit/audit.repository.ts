import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import type {
  AuthAuditCursor,
  AuthAuditEvent,
  AuthAuditRepository,
  AuthEventType,
} from './audit.types';

interface AuthAuditRow {
  id: string;
  event: AuthEventType;
  ip: string | null;
  user_agent: string | null;
  created_at: Date | string;
}

export class PostgresAuthAuditRepository implements AuthAuditRepository {
  constructor(private readonly pool: Pool) {}

  record(input: {
    userId: string | null;
    event: AuthEventType;
    ip: string | null;
    userAgent: string | null;
  }): Promise<void> {
    return withDatabaseError('auth_audit_record', async () => {
      await this.pool.query(
        `INSERT INTO auth_events (user_id, event, ip, user_agent)
         VALUES ($1, $2, $3, $4)`,
        [input.userId, input.event, input.ip, input.userAgent],
      );
    });
  }

  list(
    userId: string,
    limit: number,
    cursor?: AuthAuditCursor,
  ): Promise<{ events: AuthAuditEvent[]; hasMore: boolean }> {
    return withDatabaseError('auth_audit_list', async () => {
      const result = await this.pool.query<AuthAuditRow>(
        `SELECT id, event, ip, user_agent, created_at
         FROM auth_events
         WHERE user_id = $1
           AND ($3::timestamptz IS NULL OR (
             date_trunc('milliseconds', created_at), id
           ) < (
             date_trunc('milliseconds', $3::timestamptz), $4::uuid
           ))
         ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC
         LIMIT $2`,
        [userId, limit + 1, cursor?.createdAt ?? null, cursor?.id ?? null],
      );
      const hasMore = result.rows.length > limit;
      const events = result.rows.slice(0, limit).map((row) => ({
        id: row.id,
        event: row.event,
        ip: row.ip,
        userAgent: row.user_agent,
        createdAt: row.created_at instanceof Date
          ? row.created_at.toISOString()
          : new Date(row.created_at).toISOString(),
      }));
      return { events, hasMore };
    });
  }
}
