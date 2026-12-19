import type { Request, RequestHandler } from 'express';
import { getUserId } from '../../utils/request-user';
import { requestAuditContext } from '../../utils/request-context';
import type { ReauthProof } from '../users/account.types';
import type { AiSettingsService } from './ai-settings.service';
import {
  aiPreferenceSchema,
  aiProviderParamsSchema,
  saveAiKeySchema,
} from './ai-settings.validation';

const RECENT_REAUTH_MS = 15 * 60_000;

function proof(request: Request): ReauthProof {
  const body = request.body as { password?: string; currentPassword?: string } | undefined;
  const authenticatedAt = request.session.authenticatedAt;
  return {
    password: body?.password ?? body?.currentPassword,
    recentReauth: typeof authenticatedAt === 'number' && Date.now() - authenticatedAt <= RECENT_REAUTH_MS,
  };
}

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
    const credential = await this.service.saveKey(
      userId,
      provider,
      input,
      proof(request),
      requestAuditContext(request),
    );
    response.status(200).json({ data: credential });
  };

  readonly deleteKey: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const { provider } = aiProviderParamsSchema.parse(response.locals.validatedParams);
    const result = await this.service.deleteKey(
      userId,
      provider,
      proof(request),
      requestAuditContext(request),
    );
    response.status(200).json({ data: result });
  };

  readonly setPreference: RequestHandler = async (request, response) => {
    const userId = getUserId(request);
    const input = aiPreferenceSchema.parse(request.body);
    const preference = await this.service.setPreference(
      userId,
      input.provider,
      input.model,
      proof(request),
      requestAuditContext(request),
    );
    response.status(200).json({ data: preference });
  };
}
