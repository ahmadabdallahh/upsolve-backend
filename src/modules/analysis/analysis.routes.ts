import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { validateBody, validateParams, validateQuery } from '../../middlewares/validate.middleware';
import { AnalysisController } from './analysis.controller';
import type { AnalysisService } from './analysis.service';
import { AnalysisHistoryController, AnalysisShareController } from './analysis-history.controller';
import type { AnalysisHistoryService } from './analysis-history.service';
import type { AnalysisShareService } from './analysis-share.service';
import {
  analysisIdParamsSchema,
  bulkDeleteAnalysesSchema,
  compareAnalysesQuerySchema,
  createAnalysisSchema,
  exportQuerySchema,
  listAnalysesQuerySchema,
  shareTokenParamsSchema,
} from './analysis.validation';

export function createAnalysisRouter(
  service: AnalysisService,
  historyService?: AnalysisHistoryService,
  shareService?: AnalysisShareService,
): Router {
  const router = Router();
  const controller = new AnalysisController(service);
  const history = historyService ? new AnalysisHistoryController(historyService) : undefined;

  router.post(
    '/',
    authenticate,
    ...endpointRateLimiters['analysis-create'],
    validateBody(createAnalysisSchema),
    controller.create,
  );
  if (history) {
    router.post(
      '/bulk-delete',
      authenticate,
      ...endpointRateLimiters['analysis-write'],
      validateBody(bulkDeleteAnalysesSchema),
      history.bulkDelete,
    );
  }
  router.post(
    '/:analysisId/retry',
    authenticate,
    ...endpointRateLimiters['analysis-write'],
    validateParams(analysisIdParamsSchema),
    validateBody(createAnalysisSchema),
    controller.retry,
  );
  router.post(
    '/:analysisId/cancel',
    authenticate,
    ...endpointRateLimiters['analysis-write'],
    validateParams(analysisIdParamsSchema),
    controller.cancel,
  );
  if (history) {
    router.get(
      '/',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateQuery(listAnalysesQuerySchema),
      history.list,
    );
    router.get(
      '/compare',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateQuery(compareAnalysesQuerySchema),
      history.compare,
    );
    router.get(
      '/:analysisId/status',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateParams(analysisIdParamsSchema),
      history.status,
    );
    router.get(
      '/:analysisId/export',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateParams(analysisIdParamsSchema),
      validateQuery(exportQuerySchema),
      history.exportReport,
    );
    router.get(
      '/:analysisId/visualizations',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateParams(analysisIdParamsSchema),
      history.visualizations,
    );
    router.get(
      '/:analysisId',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateParams(analysisIdParamsSchema),
      history.get,
    );
    router.delete(
      '/:analysisId',
      authenticate,
      ...endpointRateLimiters['analysis-write'],
      validateParams(analysisIdParamsSchema),
      history.delete,
    );
  }
  if (shareService) {
    const share = new AnalysisShareController(shareService);
    router.get(
      '/:analysisId/share',
      authenticate,
      ...endpointRateLimiters['analysis-read'],
      validateParams(analysisIdParamsSchema),
      share.get,
    );
    router.post(
      '/:analysisId/share',
      authenticate,
      ...endpointRateLimiters['analysis-write'],
      validateParams(analysisIdParamsSchema),
      share.create,
    );
    router.delete(
      '/:analysisId/share',
      authenticate,
      ...endpointRateLimiters['analysis-write'],
      validateParams(analysisIdParamsSchema),
      share.revoke,
    );
  }
  return router;
}

export function createSharedAnalysisRouter(shareService: AnalysisShareService): Router {
  const router = Router();
  const controller = new AnalysisShareController(shareService);
  router.get(
    '/:token',
    ...endpointRateLimiters['analysis-read'],
    validateParams(shareTokenParamsSchema),
    controller.getPublic,
  );
  return router;
}
