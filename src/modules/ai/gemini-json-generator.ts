import type { GoogleGenAI, Schema } from '@google/genai';
import { AIProviderError } from '../../utils/application-error';
import { getTraceHeaders } from '../../utils/tracing';
import type { GeminiJsonGenerator } from './ai.types';
import type { GeminiBudget } from './gemini-budget';
import type { AiReportProvider } from './model-catalog';
import { ANALYSIS_SYSTEM_INSTRUCTION } from './section-prompts';

export class GeminiJsonGeneratorAdapter implements GeminiJsonGenerator {
  constructor(
    private readonly client: Pick<GoogleGenAI, 'models'>,
    private readonly configuredModel: string,
    private readonly budget?: GeminiBudget,
    readonly provider: AiReportProvider = 'google-genai',
  ) {}

  private lastRefund?: () => Promise<void>;

  async generateJson(
    prompt: string,
    schema: Schema,
    signal: AbortSignal,
  ): Promise<{ text: string | undefined; model: string; refund?: () => Promise<void> }> {
    this.lastRefund = undefined;
    let consumed = false;
    let refunded = false;
    const refundOnce = async (): Promise<void> => {
      if (!consumed || refunded) return;
      refunded = true;
      await this.refundBudget();
    };
    if (this.budget) {
      const allowed = await this.budget.consume();
      if (!allowed) throw new AIProviderError('AI_BUDGET_EXCEEDED', 429, false);
      consumed = true;
    }
    try {
      const response = await this.client.models.generateContent({
        model: this.configuredModel,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: {
          httpOptions: { headers: getTraceHeaders() },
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
      this.lastRefund = refundOnce;
      return {
        text: response.text,
        model: response.modelVersion || this.configuredModel,
        refund: refundOnce,
      };
    } catch (error) {
      if (signal.aborted) {
        // Why: an abort after dispatch may still consume provider work; the interpreter decides whether to refund.
        this.lastRefund = refundOnce;
        throw signal.reason ?? error;
      }
      this.lastRefund = undefined;
      await refundOnce();
      if (error instanceof AIProviderError) throw error;
      if (isRateLimited(error)) throw new AIProviderError('AI_RATE_LIMITED', 429, false);
      if (isConfigurationFailure(error)) {
        throw new AIProviderError('AI_CONFIGURATION_ERROR', 502, false);
      }
      throw new AIProviderError('AI_PROVIDER_UNAVAILABLE', 502, true);
    }
  }

  async refund(): Promise<void> {
    const pending = this.lastRefund;
    this.lastRefund = undefined;
    if (pending) await pending();
  }

  private async refundBudget(): Promise<void> {
    try {
      await this.budget?.refund?.();
    } catch {
      // Best effort: quota refund failures must not mask the provider error.
    }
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
  return status === 400 || status === 401 || status === 403 || status === 404;
}

function getStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const status = 'status' in error ? error.status : 'code' in error ? error.code : undefined;
  if (typeof status === 'number') return status;
  if (typeof status === 'string' && /^\d{3}$/.test(status)) return Number(status);
  return undefined;
}
