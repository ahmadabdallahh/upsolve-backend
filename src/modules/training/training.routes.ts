import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody, validateParams } from '../../middlewares/validate.middleware';
import { TrainingController } from './training.controller';
import type { TrainingService } from './training.service';
import { trainingItemParamsSchema, updateTrainingItemSchema } from './training.validation';

export function createTrainingRouter(service: TrainingService): Router {
  const router = Router();
  const controller = new TrainingController(service);

  router.get(
    '/plan',
    authenticate,
    ...endpointRateLimiters['analysis-read'],
    controller.getPlan,
  );
  router.post(
    '/plan/regenerate',
    authenticate,
    ...endpointRateLimiters['training-plan-write'],
    controller.regenerate,
  );
  router.post(
    '/plan/sync',
    authenticate,
    ...endpointRateLimiters['training-item-write'],
    controller.syncPlan,
  );
  router.patch(
    '/items/:itemId',
    authenticate,
    ...endpointRateLimiters['training-item-write'],
    validateParams(trainingItemParamsSchema),
    validateBody(updateTrainingItemSchema),
    controller.updateItem,
  );
  return router;
}
