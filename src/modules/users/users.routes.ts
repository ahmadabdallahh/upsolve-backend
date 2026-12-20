import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware';
import { AccountController } from './account.controller';
import type { AccountService } from './account.service';
import { deleteAccountSchema, changePasswordSchema, confirmEmailChangeSchema, requestEmailChangeSchema, twoFactorConfirmSchema, twoFactorReauthSchema, unlinkGoogleSchema } from './account.validation';
import { ActivityController } from './activity.controller';
import type { AuthAuditService } from '../audit/audit.service';
import { AvatarController } from './avatar.controller';
import type { AvatarService } from './avatar.service';
import { avatarUpload } from './avatar.upload';
import { ExportController } from './export.controller';
import type { ExportService } from './export.service';
import { PreferencesController } from './preferences.controller';
import type { PreferencesService } from './preferences.service';
import { updatePreferencesSchema } from './preferences.validation';
import { SessionsController } from './sessions.controller';
import type { SessionsService } from './sessions.service';
import { UsersController } from './users.controller';
import type { UsersService } from './users.service';
import {
  activityQuerySchema,
  exportBodySchema,
  exportPostQuerySchema,
  exportQuerySchema,
  sessionIdParamsSchema,
  updateProfileSchema,
  usernameAvailabilityQuerySchema,
} from './users.validation';

export interface UserSettingsServices {
  preferences: PreferencesService;
  avatar: AvatarService;
  sessions: SessionsService;
  audit: AuthAuditService;
  exports: ExportService;
}

export function createUsersRouter(
  service: UsersService,
  accountService?: AccountService,
  settings?: UserSettingsServices,
): Router {
  const router = Router();
  const controller = new UsersController(service);

  router.get('/username-available', authenticate, ...endpointRateLimiters['profile-read'], validateQuery(usernameAvailabilityQuerySchema), controller.checkUsername);
  router.get('/me', authenticate, ...endpointRateLimiters['profile-read'], controller.getProfile);
  router.get('/me/coaches', authenticate, ...endpointRateLimiters['profile-read'], controller.listCoaches);
  router.patch(
    '/me',
    authenticate,
    ...endpointRateLimiters['profile-write'],
    validateBody(updateProfileSchema),
    controller.updateProfile,
  );

  if (accountService) {
    const account = new AccountController(accountService);
    router.post(
      '/me/email',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(requestEmailChangeSchema),
      account.requestEmailChange,
    );
    router.post(
      '/me/email/confirm',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(confirmEmailChangeSchema),
      account.confirmEmailChange,
    );
    router.post(
      '/me/password',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(changePasswordSchema),
      account.changePassword,
    );
    router.post(
      '/me/deactivate',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(deleteAccountSchema),
      account.deactivateAccount,
    );
    router.delete(
      '/me',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(deleteAccountSchema),
      account.deleteAccount,
    );
    router.get(
      '/me/oauth-accounts',
      authenticate,
      ...endpointRateLimiters['profile-read'],
      account.listGoogleAccounts,
    );
    router.delete(
      '/me/oauth-accounts/google',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(unlinkGoogleSchema),
      account.unlinkGoogle,
    );
    router.post(
      '/me/two-factor',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(twoFactorReauthSchema),
      account.enableTwoFactor,
    );
    router.post(
      '/me/two-factor/confirm',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(twoFactorConfirmSchema),
      account.confirmTwoFactor,
    );
    router.delete(
      '/me/two-factor',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(twoFactorReauthSchema),
      account.disableTwoFactor,
    );
  }

  if (settings) {
    const preferences = new PreferencesController(settings.preferences);
    const avatar = new AvatarController(settings.avatar);
    const sessions = new SessionsController(settings.sessions);
    const activity = new ActivityController(settings.audit);
    const exporter = new ExportController(settings.exports);

    router.get('/me/preferences', authenticate, ...endpointRateLimiters['profile-read'], preferences.get);
    router.patch(
      '/me/preferences',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateBody(updatePreferencesSchema),
      preferences.update,
    );
    router.delete('/me/preferences', authenticate, ...endpointRateLimiters['profile-write'], preferences.reset);

    router.post(
      '/me/avatar',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      avatarUpload,
      avatar.upload,
    );
    router.delete('/me/avatar', authenticate, ...endpointRateLimiters['profile-write'], avatar.remove);

    router.get('/me/sessions', authenticate, ...endpointRateLimiters['profile-read'], sessions.list);
    router.delete('/me/sessions', authenticate, ...endpointRateLimiters['profile-write'], sessions.revokeOthers);
    router.delete(
      '/me/sessions/:sessionId',
      authenticate,
      ...endpointRateLimiters['profile-write'],
      validateParams(sessionIdParamsSchema),
      sessions.revokeOne,
    );

    router.get(
      '/me/activity',
      authenticate,
      ...endpointRateLimiters['profile-read'],
      validateQuery(activityQuerySchema),
      activity.list,
    );
    router.get(
      '/me/export',
      authenticate,
      ...endpointRateLimiters['account-export'],
      validateQuery(exportQuerySchema),
      exporter.download,
    );
    router.post(
      '/me/export',
      authenticate,
      ...endpointRateLimiters['account-export'],
      validateQuery(exportPostQuerySchema),
      validateBody(exportBodySchema),
      exporter.downloadPost,
    );
  }

  return router;
}
