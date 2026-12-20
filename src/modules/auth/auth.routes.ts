import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody, validateQuery } from '../../middlewares/validate.middleware';
import type { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import type { AuthControllerConfig } from './auth.controller';
import { GoogleOAuthController } from './google-oauth.controller';
import type { GoogleOAuthService } from './google-oauth.service';
import type { SessionTracker } from '../users/sessions.types';
import type { AuthAuditRecorder } from '../audit/audit.types';
import {
  emailSchemaBody,
  emailVerificationSchema,
  googleCallbackQuerySchema,
  loginSchema,
  reactivateSchema,
  resetPasswordSchema,
  signupSchema,
  twoFactorLoginSchema,
  twoFactorResendSchema,
} from './auth.validation';

export function createAuthRouter(
  service: AuthService,
  config: AuthControllerConfig,
  googleOAuthService?: GoogleOAuthService,
  frontendUrl?: string,
  sessionTracker?: SessionTracker,
  audit?: AuthAuditRecorder,
): Router {
  const router = Router();
  const controller = new AuthController(service, { ...config, sessionTracker });

  router.post('/signup', ...endpointRateLimiters.signup, validateBody(signupSchema), controller.signup);
  router.post(
    '/email-verifications/confirm',
    ...endpointRateLimiters.verification,
    validateBody(emailVerificationSchema),
    controller.confirmEmail,
  );
  router.post(
    '/email-verifications/resend',
    ...endpointRateLimiters.verification,
    validateBody(emailSchemaBody),
    controller.resendVerification,
  );
  router.post('/login', ...endpointRateLimiters.login, validateBody(loginSchema), controller.login);
  router.post(
    '/login/two-factor',
    ...endpointRateLimiters['two-factor'],
    validateBody(twoFactorLoginSchema),
    controller.loginTwoFactor,
  );
  router.post(
    '/login/two-factor/resend',
    ...endpointRateLimiters['two-factor'],
    validateBody(twoFactorResendSchema),
    controller.resendTwoFactor,
  );
  router.post(
    '/reactivate',
    ...endpointRateLimiters.login,
    validateBody(reactivateSchema),
    controller.reactivate,
  );
  router.post('/logout', ...endpointRateLimiters.auth, authenticate, controller.logout);
  router.post(
    '/password/forgot',
    ...endpointRateLimiters.recovery,
    validateBody(emailSchemaBody),
    controller.forgotPassword,
  );
  router.post(
    '/password/reset',
    ...endpointRateLimiters.recovery,
    validateBody(resetPasswordSchema),
    controller.resetPassword,
  );
  if (googleOAuthService && frontendUrl) {
    const google = new GoogleOAuthController(googleOAuthService, frontendUrl, service, { sessionTracker, audit });
    router.get('/google', ...endpointRateLimiters.oauth, google.startLogin);
    router.get(
      '/google/callback',
      ...endpointRateLimiters.oauth,
      validateQuery(googleCallbackQuerySchema, { status: 400, code: 'BAD_REQUEST' }),
      google.callback,
    );
    router.get(
      '/google/link',
      ...endpointRateLimiters.oauth,
      authenticate,
      google.startLink,
    );
    router.post(
      '/google/link',
      ...endpointRateLimiters.oauth,
      authenticate,
      google.startLink,
    );
  }
  return router;
}
