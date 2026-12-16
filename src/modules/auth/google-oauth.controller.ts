import type { Request, RequestHandler, Response } from 'express';
import { isAuthenticatedSessionCurrent } from './session-lifetime';
import type { GoogleOAuthService } from './google-oauth.service';
import { googleCallbackQuerySchema } from './auth.validation';
import { destroySession, regenerateSession, saveSession } from './session.operations';

export class GoogleOAuthController {
  constructor(
    private readonly service: GoogleOAuthService,
    private readonly frontendUrl: string,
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
    let result;
    try {
      result = await this.service.complete(
        googleCallbackQuerySchema.parse(response.locals.validatedQuery),
        storedState,
        userId,
      );
    } catch (error) {
      if (storedState?.mode === 'link' && expiredAuthenticated) {
        await destroySession(request);
        response.clearCookie('cfai.sid', response.app.locals.sessionCookie ?? { path: '/', httpOnly: true });
      }
      throw error;
    }
    if (result.type === 'login') {
      const csrfToken = request.session.csrfToken;
      await regenerateSession(request);
      if (csrfToken) request.session.csrfToken = csrfToken;
      request.session.userId = result.user.id;
      request.session.authenticatedAt = Date.now();
      request.auth = { userId: result.user.id };
      await saveSession(request);
      this.redirect(response, 'success');
      return;
    }

    if (result.type === 'linked') {
      this.redirect(response, 'linked');
      return;
    }

    this.redirect(response, 'error', result.type === 'account_link_required'
      ? 'ACCOUNT_LINK_REQUIRED'
      : 'OAUTH_FAILED');
  };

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

  private redirect(response: Response, status: string, code?: string): void {
    const destination = new URL('/auth/callback', this.frontendUrl);
    destination.searchParams.set('status', status);
    if (code) destination.searchParams.set('code', code);
    response.redirect(302, destination.toString());
  }
}
