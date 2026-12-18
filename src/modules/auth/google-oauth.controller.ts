import type { Request, RequestHandler, Response } from 'express';
import { HttpError } from '../../utils/application-error';
import { isAuthenticatedSessionCurrent } from './session-lifetime';
import type { AuthService } from './auth.service';
import type { GoogleOAuthService } from './google-oauth.service';
import type { GoogleSessionState } from './google-oauth.types';
import type { SessionTracker } from '../users/sessions.types';
import type { AuthAuditRecorder } from '../audit/audit.types';
import { requestAuditContext } from '../../utils/request-context';
import { logger } from '../../utils/logger';
import { googleCallbackQuerySchema } from './auth.validation';
import { destroySession, regenerateSession, saveSession } from './session.operations';

export class GoogleOAuthController {
  constructor(
    private readonly service: GoogleOAuthService,
    private readonly frontendUrl: string,
    private readonly authService: AuthService,
    private readonly collaborators: { sessionTracker?: SessionTracker; audit?: AuthAuditRecorder } = {},
  ) {}

  readonly startLogin: RequestHandler = async (request, response) => {
    await this.startAuthorization(request, response, 'login');
  };

  readonly startLink: RequestHandler = async (request, response) => {
    await this.startAuthorization(request, response, 'link', request.auth?.userId);
  };

  readonly callback: RequestHandler = async (request, response) => {
    const storedState = request.session.oauthState;
    request.session.oauthState = undefined;
    await saveSession(request);

    const sessionCurrent = isAuthenticatedSessionCurrent(request.session.authenticatedAt);
    const expiredAuthenticated = Boolean(request.session.userId) && !sessionCurrent;
    const userId = sessionCurrent ? request.session.userId : undefined;
    try {
      await this.completeCallback(request, response, storedState, userId);
    } catch (error) {
      if (storedState?.mode === 'link' && expiredAuthenticated) {
        await destroySession(request);
        response.clearCookie('cfai.sid', response.app.locals.sessionCookie ?? { path: '/', httpOnly: true });
      }
      if (error instanceof HttpError) {
        this.redirect(response, 'error', error.code);
        return;
      }
      throw error;
    }
  };

  private async completeCallback(
    request: Request,
    response: Response,
    storedState: GoogleSessionState | undefined,
    userId: string | undefined,
  ): Promise<void> {
    const result = await this.service.complete(
      googleCallbackQuerySchema.parse(response.locals.validatedQuery),
      storedState,
      userId,
    );
    if (result.type === 'login') {
      if (result.user.twoFactorEnabled) {
        const context = requestAuditContext(request);
        if (result.reactivated) {
          await this.collaborators.audit?.record(result.user.id, 'account_reactivated', context);
        }
        const { challengeToken } = await this.authService.issueTwoFactorChallenge(result.user);
        this.redirect(response, 'two_factor', undefined, {
          email: result.user.email,
          challengeToken,
        });
        return;
      }
      const csrfToken = request.session.csrfToken;
      await regenerateSession(request);
      if (csrfToken) request.session.csrfToken = csrfToken;
      request.session.userId = result.user.id;
      request.session.authenticatedAt = Date.now();
      request.auth = { userId: result.user.id };
      await saveSession(request);
      const context = requestAuditContext(request);
      if (this.collaborators.sessionTracker) {
        await this.collaborators.sessionTracker.touch(request.sessionID, result.user.id, context)
          .catch((error: unknown) => logger.error('session.tracking_failed', {
            errorName: error instanceof Error ? error.name : 'UnknownError',
          }));
      }
      await this.collaborators.audit?.record(result.user.id, 'login', context);
      if (result.reactivated) {
        await this.collaborators.audit?.record(result.user.id, 'account_reactivated', context);
      }
      this.redirect(response, 'success');
      return;
    }

    if (result.type === 'linked') {
      await this.collaborators.audit?.record(result.user.id, 'google_linked', requestAuditContext(request));
      this.redirect(response, 'linked');
      return;
    }

    this.redirect(response, 'error', result.type === 'account_link_required'
      ? 'ACCOUNT_LINK_REQUIRED'
      : 'OAUTH_FAILED');
  }

  private async startAuthorization(
    request: Request,
    response: Response,
    mode: 'login' | 'link',
    userId?: string,
  ): Promise<void> {
    const authorization = await this.service.begin(mode, userId);
    request.session.oauthState = authorization.state;
    await saveSession(request);
    response.redirect(302, authorization.authorizationUrl);
  }

  private redirect(
    response: Response,
    status: string,
    code?: string,
    params?: Record<string, string>,
  ): void {
    const destination = new URL('/auth/callback', this.frontendUrl);
    destination.searchParams.set('status', status);
    if (code) destination.searchParams.set('code', code);
    for (const [key, value] of Object.entries(params ?? {})) {
      destination.searchParams.set(key, value);
    }
    response.redirect(302, destination.toString());
  }
}
