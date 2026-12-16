import type { RequestHandler } from 'express';
import type { AuthService } from './auth.service';
import { publicUser } from './auth.mapper';
import { destroySession, regenerateSession, saveSession } from './session.operations';

export interface AuthControllerConfig {
  cookieSecure: boolean;
  cookieSameSite: 'lax' | 'none';
}

export class AuthController {
  constructor(
    private readonly service: AuthService,
    private readonly config: AuthControllerConfig,
  ) {}

  readonly signup: RequestHandler = async (request, response) => {
    await this.service.signup(request.body);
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
    const user = await this.service.login(request.body);
    const csrfToken = request.session.csrfToken;
    await regenerateSession(request);
    if (csrfToken) request.session.csrfToken = csrfToken;
    request.session.userId = user.id;
    request.session.authenticatedAt = Date.now();
    request.auth = { userId: user.id };
    await saveSession(request);
    response.status(200).json({ data: { user: publicUser(user) } });
  };

  readonly logout: RequestHandler = async (request, response) => {
    await destroySession(request);
    response.clearCookie('cfai.sid', {
      httpOnly: true,
      path: '/',
      secure: this.config.cookieSecure,
      sameSite: this.config.cookieSameSite,
    });
    response.status(204).end();
  };

  readonly forgotPassword: RequestHandler = async (request, response) => {
    await this.service.forgotPassword(request.body.email);
    response.status(202).json({
      data: { message: 'If an account matches, password-reset instructions will be sent.' },
    });
  };

  readonly resetPassword: RequestHandler = async (request, response) => {
    await this.service.resetPassword(request.body);
    response.status(204).end();
  };
}
