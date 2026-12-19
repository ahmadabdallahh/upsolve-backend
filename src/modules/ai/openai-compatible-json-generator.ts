import type { Schema } from '@google/genai';
import { AIProviderError } from '../../utils/application-error';
import { readBoundedText } from '../../utils/read-bounded-text';
import { getTraceHeaders } from '../../utils/tracing';
import { safeFetch, SafeFetchValidationError } from '../../utils/safe-fetch';
import type { GeminiJsonGenerator } from './ai.types';
import { normalizeBaseUrl } from './ai-settings.service';
import type { AiReportProvider } from './model-catalog';
import { ANALYSIS_SYSTEM_INSTRUCTION } from './section-prompts';

const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_MODEL_LENGTH = 128;

export interface OpenAiCompatibleGeneratorOptions {
  provider: AiReportProvider;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export class OpenAiCompatibleJsonGenerator implements GeminiJsonGenerator {
  readonly provider: AiReportProvider;
  private readonly baseUrl: string;

  constructor(private readonly options: OpenAiCompatibleGeneratorOptions) {
    this.provider = options.provider;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
  }

  async generateJson(
    prompt: string,
    schema: Schema,
    signal: AbortSignal,
  ): Promise<{ text: string | undefined; model: string }> {
    let baseUrl: string;
    try {
      baseUrl = await normalizeBaseUrl(this.baseUrl);
    } catch {
      throw new AIProviderError('AI_CONFIGURATION_ERROR', 502, false);
    }

    let response: Response;
    try {
      response = await safeFetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.options.apiKey}`,
          'Content-Type': 'application/json',
          ...getTraceHeaders(),
        },
        body: JSON.stringify({
          model: this.options.model,
          messages: [
            {
              role: 'system',
              content: `${ANALYSIS_SYSTEM_INSTRUCTION} The JSON must match this schema: ${JSON.stringify(schema)}`,
            },
            { role: 'user', content: prompt },
          ],
          temperature: 0.2,
          max_tokens: 2_000,
          response_format: { type: 'json_object' },
        }),
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      if (error instanceof SafeFetchValidationError) {
        throw new AIProviderError('AI_CONFIGURATION_ERROR', 502, false);
      }
      throw new AIProviderError('AI_PROVIDER_UNAVAILABLE', 502, true);
    }

    if (response.status >= 300 && response.status < 400) {
      await cancelResponseBody(response);
      throw new AIProviderError('AI_CONFIGURATION_ERROR', 502, false);
    }
    if (!response.ok) {
      await cancelResponseBody(response);
      if (response.status === 429) throw new AIProviderError('AI_RATE_LIMITED', 429, false);
      if ([400, 401, 403, 404].includes(response.status)) {
        throw new AIProviderError('AI_CONFIGURATION_ERROR', 502, false);
      }
      throw new AIProviderError('AI_PROVIDER_UNAVAILABLE', 502, true);
    }

    let json: {
      model?: string;
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    try {
      json = JSON.parse(await readBoundedText(response, MAX_RESPONSE_BYTES)) as typeof json;
    } catch {
      throw new AIProviderError('AI_INVALID_OUTPUT', 502, true);
    }
    const model = typeof json.model === 'string' && json.model.trim().length > 0
      ? json.model.trim().slice(0, MAX_MODEL_LENGTH)
      : this.options.model;
    return {
      text: json.choices?.[0]?.message?.content ?? undefined,
      model,
    };
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Body cancellation is best-effort cleanup.
  }
}
