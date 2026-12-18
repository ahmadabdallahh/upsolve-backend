import type { Request, RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import { DEFAULT_SESSION_COOKIE } from '../../middlewares/authenticate.middleware';
import { destroySession } from '../auth/session.operations';
import { requestAuditContext } from '../../utils/request-context';
import type { AccountService } from './account.service';
import type { ReauthProof } from './account.types';

const RECENT_REAUTH_MS = 15 * 60_000;

export class AccountController {
  constructor(private readonly service: AccountService) {}

  readonly requestEmailChange: RequestHandler = async (request, response) => {
    await this.service.requestEmailChange(getUserId(request), request.body.email, proof(request), requestAuditContext(request));
    response.status(202).json({ data: { message: 'If the address is available, verification instructions will be sent.' } });
  };

  readonly confirmEmailChange: RequestHandler = async (request, response) => {
    const user = await this.service.confirmEmailChange(getUserId(request), request.body.code, proof(request), requestAuditContext(request));
    response.status(200).json({ data: { user } });
  };

  readonly changePassword: RequestHandler = async (request, response) => {
    await this.service.changePassword(
      getUserId(request),
      request.body,
      proof(request),
      requestAuditContext(request),
      request.sessionID,
    );
    response.status(204).end();
  };

  readonly deactivateAccount: RequestHandler = async (request, response) => {
    await this.service.deactivateAccount(getUserId(request), proof(request), requestAuditContext(request));
    await destroySession(request);
    response.clearCookie('cfai.sid', request.app.locals.sessionCookie ?? DEFAULT_SESSION_COOKIE);
    response.status(204).end();
  };

  readonly deleteAccount: RequestHandler = async (request, response) => {
    await this.service.deleteAccount(getUserId(request), proof(request), requestAuditContext(request));
    await destroySession(request);
    response.clearCookie('cfai.sid', request.app.locals.sessionCookie ?? DEFAULT_SESSION_COOKIE);
    response.status(204).end();
  };

  readonly listGoogleAccounts: RequestHandler = async (request, response) => {
    const accounts = await this.service.listGoogleAccounts(getUserId(request));
    response.status(200).json({ data: { accounts } });
  };

  readonly unlinkGoogle: RequestHandler = async (request, response) => {
    await this.service.unlinkGoogle(getUserId(request), request.body.password, requestAuditContext(request));
    response.status(204).end();
  };

  readonly enableTwoFactor: RequestHandler = async (request, response) => {
    await this.service.enableTwoFactor(getUserId(request), proof(request), requestAuditContext(request));
    response.status(202).json({
      data: { message: 'If two-factor setup can proceed, a verification code will be sent.' },
    });
  };

  readonly confirmTwoFactor: RequestHandler = async (request, response) => {
    const user = await this.service.confirmTwoFactor(
      getUserId(request),
      request.body.code,
      requestAuditContext(request),
    );
    response.status(200).json({ data: { user } });
  };

  readonly disableTwoFactor: RequestHandler = async (request, response) => {
    const user = await this.service.disableTwoFactor(
      getUserId(request),
      proof(request),
      requestAuditContext(request),
    );
    response.status(200).json({ data: { user } });
  };
}

function proof(request: Request): ReauthProof {
  const body = request.body as { password?: string; currentPassword?: string } | undefined;
  const authenticatedAt = request.session.authenticatedAt;
  return {
    password: body?.password ?? body?.currentPassword,
    recentReauth: typeof authenticatedAt === 'number' && Date.now() - authenticatedAt <= RECENT_REAUTH_MS,
  };
}
