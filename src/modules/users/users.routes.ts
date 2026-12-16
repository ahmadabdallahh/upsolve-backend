import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody } from '../../middlewares/validate.middleware';
import { AccountController } from './account.controller';
import type { AccountService } from './account.service';
import {
  changePasswordSchema,
  confirmEmailChangeSchema,
  deleteAccountSchema,
  requestEmailChangeSchema,
  unlinkGoogleSchema,
} from './account.validation';
import { UsersController } from './users.controller';
import type { UsersService } from './users.service';
import { updateProfileSchema } from './users.validation';

export function createUsersRouter(service: UsersService, accountService?: AccountService): Router {
  const router = Router();
  const controller = new UsersController(service);

  router.get('/me', authenticate, ...endpointRateLimiters['profile-read'], controller.getProfile);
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
  }
  return router;
}
