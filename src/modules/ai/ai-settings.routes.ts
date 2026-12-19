import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody, validateParams } from '../../middlewares/validate.middleware';
import { AiSettingsController } from './ai-settings.controller';
import type { AiSettingsService } from './ai-settings.service';
import { aiPreferenceSchema, aiProviderParamsSchema, aiReauthSchema, saveAiKeySchema } from './ai-settings.validation';

export function createAiSettingsRouter(service: AiSettingsService): Router {
  const router = Router();
  const controller = new AiSettingsController(service);

  router.get('/settings', authenticate, ...endpointRateLimiters['profile-read'], controller.getSettings);
  router.put(
    '/keys/:provider',
    authenticate,
    ...endpointRateLimiters['profile-write'],
    validateParams(aiProviderParamsSchema),
    validateBody(saveAiKeySchema),
    controller.saveKey,
  );
  router.delete(
    '/keys/:provider',
    authenticate,
    ...endpointRateLimiters['profile-write'],
    validateParams(aiProviderParamsSchema),
    validateBody(aiReauthSchema),
    controller.deleteKey,
  );
  router.put(
    '/preference',
    authenticate,
    ...endpointRateLimiters['profile-write'],
    validateBody(aiPreferenceSchema),
    controller.setPreference,
  );
  return router;
}
