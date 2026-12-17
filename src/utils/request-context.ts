import type { Request } from 'express';
import type { AuditContext } from '../modules/audit/audit.types';

export function requestAuditContext(request: Request): AuditContext {
  const userAgent = request.get('user-agent');
  return {
    ip: request.ip ?? null,
    userAgent: userAgent ? userAgent.slice(0, 512) : null,
  };
}
