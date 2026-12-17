import type { Pool, PoolClient } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import type { AdminAuditInsertInput, AdminAuditListFilter, AdminAuditListResult } from './admin.types';
import type { AdminAuditAction, AdminAuditEvent } from './rbac.types';

interface AdminAuditRow {
  id: string;
  actor_user_id: string | null;
  target_user_id: string | null;
  action: AdminAuditAction;
  metadata: unknown;
  ip: string | null;
  user_agent: string | null;
  created_at: Date | string;
}

export async function insertAdminAuditEvent(
  client: PoolClient,
  input: AdminAuditInsertInput,
): Promise<void> {
  await client.query(
    `INSERT INTO admin_audit_events
       (actor_user_id, target_user_id, action, metadata, ip, user_agent)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
    [
      input.actorUserId,
      input.targetUserId,
      input.action,
      JSON.stringify(input.metadata),
      input.ip,
      input.userAgent,
    ],
  );
}

export class PostgresAdminAuditRepository {
  constructor(private readonly pool: Pool) {}

  record(input: AdminAuditInsertInput): Promise<void> {
    return withDatabaseError('admin_audit_record', async () => {
      await this.pool.query(
        `INSERT INTO admin_audit_events
           (actor_user_id, target_user_id, action, metadata, ip, user_agent)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
        [
          input.actorUserId,
          input.targetUserId,
          input.action,
          JSON.stringify(input.metadata),
          input.ip,
          input.userAgent,
        ],
      );
    });
  }

  list(filter: AdminAuditListFilter): Promise<AdminAuditListResult> {
    return withDatabaseError('admin_audit_list', async () => {
      const result = await this.pool.query<AdminAuditRow>(
        `SELECT id, actor_user_id, target_user_id, action, metadata, ip, user_agent, created_at
         FROM admin_audit_events
         WHERE ($1::uuid IS NULL OR actor_user_id = $1::uuid)
           AND ($2::uuid IS NULL OR target_user_id = $2::uuid)
           AND ($3::text IS NULL OR action = $3::text)
           AND ($4::timestamptz IS NULL OR (date_trunc('milliseconds', created_at), id)
             < (date_trunc('milliseconds', $4::timestamptz), $5::uuid))
         ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC
         LIMIT $6`,
        [
          filter.actorUserId ?? null,
          filter.targetUserId ?? null,
          filter.action ?? null,
          filter.cursor?.createdAt ?? null,
          filter.cursor?.id ?? null,
          filter.limit + 1,
        ],
      );
      const hasMore = result.rows.length > filter.limit;
      const events = result.rows.slice(0, filter.limit).map(toAdminAuditEvent);
      return { events, hasMore };
    });
  }
}

function toAdminAuditEvent(row: AdminAuditRow): AdminAuditEvent {
  return {
    id: row.id,
    actorUserId: row.actor_user_id,
    targetUserId: row.target_user_id,
    action: row.action,
    metadata: normalizeMetadata(row.metadata),
    ip: row.ip,
    userAgent: row.user_agent,
    createdAt: toIso(row.created_at),
  };
}

function normalizeMetadata(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
