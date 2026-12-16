import type { RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import type { AiSettingsService } from './ai-settings.service';
import { aiPreferenceSchema, aiProviderParamsSchema, saveAiKeySchema } from './ai-settings.validation';

export class AiSettingsController {
  constructor(private readonly service: AiSettingsService) {}

  readonly getSettings: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const settings = await this.service.getSettings(userId);
    response.status(200).json({ data: settings });
  };

  readonly saveKey: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const { provider } = aiProviderParamsSchema.parse(response.locals.validatedParams);
    const input = saveAiKeySchema.parse(request.body);
    const credential = await this.service.saveKey(userId, provider, input);
    response.status(200).json({ data: credential });
  };

  readonly deleteKey: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const { provider } = aiProviderParamsSchema.parse(response.locals.validatedParams);
    const result = await this.service.deleteKey(userId, provider);
    response.status(200).json({ data: result });
  };

  readonly setPreference: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const input = aiPreferenceSchema.parse(request.body);
    const preference = await this.service.setPreference(userId, input.provider, input.model);
    response.status(200).json({ data: preference });
  };
}
