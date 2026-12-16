import type { Schema } from '@google/genai';
import { AIProviderError } from '../../utils/application-error';
import type { GeminiJsonGenerator } from './ai.types';
import type { AiReportProvider } from './model-catalog';
import { ANALYSIS_SYSTEM_INSTRUCTION } from './section-prompts';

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
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.options.apiKey}`,
          'Content-Type': 'application/json',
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
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      throw new AIProviderError('AI_PROVIDER_UNAVAILABLE', 502, true);
    }

    if (!response.ok) {
      if (response.status === 429) throw new AIProviderError('AI_RATE_LIMITED', 429, false);
      if ([400, 401, 403, 404].includes(response.status)) {
        throw new AIProviderError('AI_CONFIGURATION_ERROR', 502, false);
      }
      throw new AIProviderError('AI_PROVIDER_UNAVAILABLE', 502, true);
    }

    const json = await response.json() as {
      model?: string;
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    return {
      text: json.choices?.[0]?.message?.content ?? undefined,
      model: json.model || this.options.model,
    };
  }
}
