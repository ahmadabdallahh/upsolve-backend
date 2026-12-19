import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { endpointRateLimiters } from '../../middlewares/endpoint-rate-limit.middleware';
import { getUserId } from '../../utils/request-user';
import type { UserAiQuota } from './ai-user-quota';

export function createAiUsageRouter(quota: UserAiQuota): Router {
  const router = Router();

  router.get('/usage', authenticate, ...endpointRateLimiters['profile-read'], async (request, response) => {
    const usage = await quota.getUsage(getUserId(request));
    response.status(200).json({ data: usage });
  });

  return router;
}
