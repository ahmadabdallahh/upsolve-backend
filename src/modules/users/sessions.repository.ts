import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import type { AuditContext } from '../audit/audit.types';
import type { SessionRepository, UserSession } from './sessions.types';

interface SessionRow {
  sid: string;
  ip: string | null;
  user_agent: string | null;
  created_at: Date | string;
  last_seen_at: Date | string;
}

export class PostgresSessionRepository implements SessionRepository {
  constructor(private readonly pool: Pool) {}

  touch(sessionId: string, userId: string, context: AuditContext): Promise<void> {
    return withDatabaseError('user_session_touch', async () => {
      await this.pool.query(
        `INSERT INTO user_sessions (sid, user_id, ip, user_agent)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (sid) DO UPDATE SET
           user_id = EXCLUDED.user_id,
           ip = COALESCE(EXCLUDED.ip, user_sessions.ip),
           user_agent = COALESCE(EXCLUDED.user_agent, user_sessions.user_agent),
           last_seen_at = now()
         WHERE user_sessions.last_seen_at <= now() - interval '5 minutes'`,
        [sessionId, userId, context.ip, context.userAgent],
      );
    });
  }

  list(userId: string, currentSessionId: string): Promise<UserSession[]> {
    return withDatabaseError('user_session_list', async () => {
      const result = await this.pool.query<SessionRow>(
        `SELECT us.sid, us.ip, us.user_agent, us.created_at, us.last_seen_at
         FROM user_sessions us
         JOIN session s ON s.sid = us.sid
         WHERE us.user_id = $1 AND s.expire > now()
         ORDER BY us.last_seen_at DESC, us.created_at DESC`,
        [userId],
      );
      return result.rows.map((row) => ({
        id: row.sid,
        current: row.sid === currentSessionId,
        ip: row.ip,
        userAgent: row.user_agent,
        createdAt: toIso(row.created_at),
        lastSeenAt: toIso(row.last_seen_at),
      }));
    });
  }

  revokeOthers(userId: string, currentSessionId: string): Promise<number> {
    return withDatabaseError('user_session_revoke_others', async () => {
      const result = await this.pool.query(
        `DELETE FROM session
         WHERE sess->>'userId' = $1 AND sid <> $2`,
        [userId, currentSessionId],
      );
      return result.rowCount ?? 0;
    });
  }

  revokeOne(userId: string, sessionId: string): Promise<boolean> {
    return withDatabaseError('user_session_revoke_one', async () => {
      const result = await this.pool.query(
        `DELETE FROM session
         WHERE sid = $1 AND sess->>'userId' = $2`,
        [sessionId, userId],
      );
      return result.rowCount === 1;
    });
  }
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
