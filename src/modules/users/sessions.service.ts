import { NotFoundError } from '../../utils/application-error';
import type { AuditContext } from '../audit/audit.types';
import type { SessionRepository, SessionTracker, UserSession } from './sessions.types';

export class SessionsService implements SessionTracker {
  constructor(private readonly repository: SessionRepository) {}

  touch(sessionId: string, userId: string, context: AuditContext): Promise<void> {
    return this.repository.touch(sessionId, userId, context);
  }

  list(userId: string, currentSessionId: string): Promise<UserSession[]> {
    return this.repository.list(userId, currentSessionId);
  }

  revokeOthers(userId: string, currentSessionId: string): Promise<number> {
    return this.repository.revokeOthers(userId, currentSessionId);
  }

  async revokeOne(userId: string, sessionId: string): Promise<void> {
    if (!await this.repository.revokeOne(userId, sessionId)) throw new NotFoundError();
  }
}
