import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import { requestAuditContext } from '../../utils/request-context';
import { DEFAULT_SESSION_COOKIE } from '../../middlewares/authenticate.middleware';
import { destroySession } from '../auth/session.operations';
import type { SessionsService } from './sessions.service';
import { sessionIdParamsSchema } from './users.validation';

export class SessionsController {
  constructor(private readonly service: SessionsService) {}

  readonly list: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    await this.service.touch(request.sessionID, userId, requestAuditContext(request));
    const sessions = await this.service.list(userId, request.sessionID);
    response.status(200).json({ data: { sessions } });
  };

  readonly revokeOthers: RequestHandler = async (request, response) => {
    const revoked = await this.service.revokeOthers(getUserId(request), request.sessionID);
    response.status(200).json({ data: { revoked } });
  };

  readonly revokeOne: RequestHandler = async (request, response) => {
    const { sessionId } = sessionIdParamsSchema.parse(response.locals.validatedParams);
    if (sessionId === request.sessionID) {
      await destroySession(request);
      response.clearCookie('cfai.sid', request.app.locals.sessionCookie ?? DEFAULT_SESSION_COOKIE);
      response.status(204).end();
      return;
    }
    await this.service.revokeOne(getUserId(request), sessionId);
    response.status(204).end();
  };
}
