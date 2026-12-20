import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import type { ContestService } from './contest.service';
import {
  contestDetailQuerySchema,
  contestParamsSchema,
  listContestsQuerySchema,
} from './contests.validation';

export class ContestsController {
  constructor(private readonly service: ContestService) {}

  readonly list: RequestHandler = async (request, response) => {
    const query = listContestsQuerySchema.parse(response.locals.validatedQuery);
    const controller = new AbortController();
    const onClose = () => {
      if (!response.writableEnded) controller.abort(new Error('Client disconnected.'));
    };
    response.once('close', onClose);
    try {
      const data = await this.service.list(getUserId(request), query, controller.signal);
      response.status(200).json({ data });
    } finally {
      response.removeListener('close', onClose);
    }
  };

  readonly get: RequestHandler = async (request, response) => {
    const { contestId } = contestParamsSchema.parse(response.locals.validatedParams);
    const query = contestDetailQuerySchema.parse(response.locals.validatedQuery);
    const controller = new AbortController();
    const onClose = () => {
      if (!response.writableEnded) controller.abort(new Error('Client disconnected.'));
    };
    response.once('close', onClose);
    try {
      const data = await this.service.getDetail(getUserId(request), contestId, query, controller.signal);
      response.status(200).json({ data });
    } finally {
      response.removeListener('close', onClose);
    }
  };

  readonly listIcpc: RequestHandler = async (_request, response) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!response.writableEnded) controller.abort(new Error('Client disconnected.'));
    };
    response.once('close', onClose);
    try {
      const contests = await this.service.listIcpcContests(controller.signal);
      response.status(200).json({ data: { contests } });
    } finally {
      response.removeListener('close', onClose);
    }
  };
}
