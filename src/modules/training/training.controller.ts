import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import type { TrainingService } from './training.service';
import { trainingItemParamsSchema, updateTrainingItemSchema } from './training.validation';

export class TrainingController {
  constructor(private readonly service: TrainingService) {}

  readonly getPlan: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const result = await this.service.getPlan(userId);
    response.status(200).json({ data: result });
  };

  readonly regenerate: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const controller = new AbortController();
    const onClose = () => {
      if (!response.writableEnded) controller.abort(new Error('Client disconnected.'));
    };
    response.once('close', onClose);
    try {
      const result = await this.service.regenerate(userId, controller.signal);
      response.status(200).json({ data: result });
    } finally {
      response.removeListener('close', onClose);
    }
  };

  readonly nextWeek: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const controller = new AbortController();
    const onClose = () => {
      if (!response.writableEnded) controller.abort(new Error('Client disconnected.'));
    };
    response.once('close', onClose);
    try {
      const result = await this.service.nextWeek(userId, controller.signal);
      response.status(200).json({ data: result });
    } finally {
      response.removeListener('close', onClose);
    }
  };

  readonly updateItem: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const { itemId } = trainingItemParamsSchema.parse(response.locals.validatedParams);
    const { status } = updateTrainingItemSchema.parse(request.body);
    const result = await this.service.updateItem(userId, itemId, status);
    response.status(200).json({ data: result });
  };

  readonly syncPlan: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const controller = new AbortController();
    const onClose = () => {
      if (!response.writableEnded) controller.abort(new Error('Client disconnected.'));
    };
    response.once('close', onClose);
    try {
      const result = await this.service.syncPlan(userId, controller.signal);
      response.status(200).json({ data: result });
    } finally {
      response.removeListener('close', onClose);
    }
  };
}
