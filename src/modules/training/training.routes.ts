import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware';
import { TrainingController } from './training.controller';
import type { TrainingService } from './training.service';
import {
  trainingEmptyBodySchema,
  trainingEmptyQuerySchema,
  trainingItemParamsSchema,
  updateTrainingItemSchema,
} from './training.validation';

export function createTrainingRouter(service: TrainingService): Router {
  const router = Router();
  const controller = new TrainingController(service);

  router.get(
    '/plan',
    authenticate,
    ...endpointRateLimiters['analysis-read'],
    validateQuery(trainingEmptyQuerySchema),
    controller.getPlan,
  );
  router.post(
    '/plan/regenerate',
    authenticate,
    ...endpointRateLimiters['training-plan-write'],
    validateQuery(trainingEmptyQuerySchema),
    validateBody(trainingEmptyBodySchema),
    controller.regenerate,
  );
  router.post(
    '/plan/next-week',
    authenticate,
    ...endpointRateLimiters['training-plan-write'],
    validateQuery(trainingEmptyQuerySchema),
    validateBody(trainingEmptyBodySchema),
    controller.nextWeek,
  );
  router.post(
    '/plan/sync',
    authenticate,
    ...endpointRateLimiters['training-sync-write'],
    validateQuery(trainingEmptyQuerySchema),
    validateBody(trainingEmptyBodySchema),
    controller.syncPlan,
  );
  router.patch(
    '/items/:itemId',
    authenticate,
    ...endpointRateLimiters['training-item-write'],
    validateQuery(trainingEmptyQuerySchema),
    validateParams(trainingItemParamsSchema),
    validateBody(updateTrainingItemSchema),
    controller.updateItem,
  );
  return router;
}
