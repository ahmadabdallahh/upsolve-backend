import { GoogleGenAI } from '@google/genai';
import { genai } from '../../config/genai';
import { GeminiAnalysisInterpreter } from './analysis-interpreter';
import type { AnalysisInterpreter } from './ai.types';
import type { AiRunSelection, AiSettingsService, ResolvedAiRun } from './ai-settings.service';
import type { GeminiBudget } from './gemini-budget';
import { userScopedBudget, type UserAiQuota } from './ai-user-quota';
import { GeminiJsonGeneratorAdapter } from './gemini-json-generator';
import { OpenAiCompatibleJsonGenerator } from './openai-compatible-json-generator';

export interface AiInterpreterResolver {
  resolve(
    userId: string,
    selection?: AiRunSelection,
  ): Promise<{ primary: AnalysisInterpreter; fallback?: AnalysisInterpreter }>;
}

export function buildInterpreter(
  run: ResolvedAiRun,
  budget: GeminiBudget,
  userId?: string,
  quota?: UserAiQuota,
): AnalysisInterpreter {
  if (run.provider === 'gemini') {
    const client = run.usesServerKey ? genai : new GoogleGenAI({ apiKey: run.apiKey });
    const effectiveBudget = run.usesServerKey && userId && quota
      ? userScopedBudget(userId, budget, quota)
      : budget;
    return new GeminiAnalysisInterpreter(
      new GeminiJsonGeneratorAdapter(
        client,
        run.model,
        run.usesServerKey ? effectiveBudget : undefined,
        'google-genai',
      ),
    );
  }
  if (!run.baseUrl) throw new Error('OpenAI-compatible provider requires a base URL.');
  return new GeminiAnalysisInterpreter(
    new OpenAiCompatibleJsonGenerator({
      provider: run.reportProvider,
      baseUrl: run.baseUrl,
      apiKey: run.apiKey,
      model: run.model,
    }),
  );
}

export class AiRuntimeResolver implements AiInterpreterResolver {
  constructor(
    private readonly settings: AiSettingsService,
    private readonly budget: GeminiBudget,
    private readonly quota?: UserAiQuota,
  ) {}

  async resolve(
    userId: string,
    selection?: AiRunSelection,
  ): Promise<{ primary: AnalysisInterpreter; fallback?: AnalysisInterpreter }> {
    const run = await this.settings.resolveRun(userId, selection);
    const primary = buildInterpreter(run, this.budget, userId, this.quota);
    if (run.usesServerKey) return { primary };
    return {
      primary,
      fallback: buildInterpreter(this.settings.serverGeminiRun(), this.budget, userId, this.quota),
    };
  }
}
