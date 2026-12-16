import type { GoogleGenAI, Schema } from '@google/genai';
import { AIProviderError } from '../../utils/application-error';
import type { GeminiJsonGenerator } from './ai.types';
import { ANALYSIS_SYSTEM_INSTRUCTION } from './section-prompts';

export class GeminiJsonGeneratorAdapter implements GeminiJsonGenerator {
  private budgetDay = '';
  private budgetUsed = 0;

  constructor(
    private readonly client: Pick<GoogleGenAI, 'models'>,
    private readonly configuredModel: string,
    private readonly dailyRequestBudget = Number.POSITIVE_INFINITY,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async generateJson(
    prompt: string,
    schema: Schema,
    signal: AbortSignal,
  ): Promise<{ text: string | undefined; model: string }> {
    this.assertBudget();
    try {
      const response = await this.client.models.generateContent({
        model: this.configuredModel,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: {
          responseMimeType: 'application/json',
          responseSchema: schema,
          abortSignal: signal,
          temperature: 0.2,
          maxOutputTokens: 2_000,
          systemInstruction: ANALYSIS_SYSTEM_INSTRUCTION,
        },
      });
      if (response.promptFeedback?.blockReason || isSafetyFinish(response.candidates?.[0]?.finishReason)) {
        throw new AIProviderError('AI_SAFETY_REJECTED', 502, false);
      }
      return {
        text: response.text,
        model: response.modelVersion || this.configuredModel,
      };
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      if (error instanceof AIProviderError) throw error;
      if (isRateLimited(error)) throw new AIProviderError('AI_RATE_LIMITED', 429, false);
      if (isConfigurationFailure(error)) {
        throw new AIProviderError('AI_CONFIGURATION_ERROR', 502, false);
      }
      throw new AIProviderError('AI_PROVIDER_UNAVAILABLE', 502, true);
    }
  }

  private assertBudget(): void {
    const day = this.now().toISOString().slice(0, 10);
    if (day !== this.budgetDay) {
      this.budgetDay = day;
      this.budgetUsed = 0;
    }
    if (this.budgetUsed >= this.dailyRequestBudget) {
      throw new AIProviderError('AI_BUDGET_EXCEEDED', 429, false);
    }
    this.budgetUsed += 1;
  }
}

function isSafetyFinish(reason: unknown): boolean {
  return typeof reason === 'string' && reason.toUpperCase().includes('SAFETY');
}

function isRateLimited(error: unknown): boolean {
  return getStatus(error) === 429;
}

function isConfigurationFailure(error: unknown): boolean {
  const status = getStatus(error);
  return status === 400 || status === 401 || status === 403;
}

function getStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const status = 'status' in error ? error.status : 'code' in error ? error.code : undefined;
  if (typeof status === 'number') return status;
  if (typeof status === 'string' && /^\d{3}$/.test(status)) return Number(status);
  return undefined;
}
