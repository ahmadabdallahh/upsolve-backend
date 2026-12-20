import type { Request, RequestHandler, Response } from 'express';
import type { SessionTracker } from '../users/sessions.types';
import { requestAuditContext } from '../../utils/request-context';
import { logger } from '../../utils/logger';
import type { AuthService } from './auth.service';
import { publicUser } from './auth.mapper';
import { destroySession, regenerateSession, saveSession } from './session.operations';
import type { UserAccount } from './auth.types';

export interface AuthControllerConfig {
  cookieSecure: boolean;
  cookieSameSite: 'lax' | 'none';
  sessionTracker?: SessionTracker;
}

export class AuthController {
  constructor(
    private readonly service: AuthService,
    private readonly config: AuthControllerConfig,
  ) {}

  readonly signup: RequestHandler = async (request, response) => {
    await this.service.signup(request.body, requestAuditContext(request));
    response.status(202).json({
      data: { message: 'If registration can proceed, verification instructions will be sent.' },
    });
  };

  readonly confirmEmail: RequestHandler = async (request, response) => {
    await this.service.confirmEmail(request.body);
    response.status(200).json({ data: { message: 'Email verified. You can now log in.' } });
  };

  readonly resendVerification: RequestHandler = async (request, response) => {
    await this.service.resendVerification(request.body.email);
    response.status(202).json({
      data: { message: 'If the account needs verification, instructions will be sent.' },
    });
  };

  readonly login: RequestHandler = async (request, response) => {
    const outcome = await this.service.login(request.body, requestAuditContext(request));
    if (outcome.twoFactorRequired) {
      response.status(202).json({
        data: {
          twoFactorRequired: true,
          email: outcome.email,
          challengeToken: outcome.challengeToken,
        },
      });
      return;
    }
    await this.establishSession(request, response, outcome.user);
  };

  readonly loginTwoFactor: RequestHandler = async (request, response) => {
    const user = await this.service.verifyTwoFactorLogin(request.body, requestAuditContext(request));
    await this.establishSession(request, response, user);
  };

  readonly resendTwoFactor: RequestHandler = async (request, response) => {
    await this.service.resendTwoFactorCode(request.body);
    response.status(202).json({
      data: { message: 'If two-factor is enabled, a new code will be sent.' },
    });
  };

  private async establishSession(
    request: Request,
    response: Response,
    user: UserAccount,
  ): Promise<void> {
    const csrfToken = request.session.csrfToken;
    await regenerateSession(request);
    if (csrfToken) request.session.csrfToken = csrfToken;
    request.session.userId = user.id;
    request.session.authenticatedAt = Date.now();
    request.auth = { userId: user.id };
    await saveSession(request);
    if (this.config.sessionTracker) {
      await this.config.sessionTracker.touch(request.sessionID, user.id, requestAuditContext(request))
        .catch((error: unknown) => logger.error('session.tracking_failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }));
    }
    response.status(200).json({ data: { user: publicUser(user) } });
  }

  readonly logout: RequestHandler = async (request, response) => {
    const userId = request.auth?.userId ?? request.session.userId;
    if (userId) await this.service.logout(userId, requestAuditContext(request));
    await destroySession(request);
    response.clearCookie('cfai.sid', request.app.locals.sessionCookie ?? {
      httpOnly: true,
      path: '/',
      secure: this.config.cookieSecure,
      sameSite: this.config.cookieSameSite,
    });
    response.status(204).end();
  };

  readonly reactivate: RequestHandler = async (request, response) => {
    const user = await this.service.reactivate(request.body, requestAuditContext(request));
    response.status(200).json({ data: { user, message: 'Account reactivated. You can now log in.' } });
  };

  readonly forgotPassword: RequestHandler = async (request, response) => {
    await this.service.forgotPassword(request.body.email);
    response.status(202).json({
      data: { message: 'If an account matches, password-reset instructions will be sent.' },
    });
  };

  readonly resetPassword: RequestHandler = async (request, response) => {
    await this.service.resetPassword(request.body, requestAuditContext(request));
    response.status(204).end();
  };
}
