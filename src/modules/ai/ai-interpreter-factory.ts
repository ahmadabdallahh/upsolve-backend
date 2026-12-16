import { GoogleGenAI } from '@google/genai';
import { genai } from '../../config/genai';
import { GeminiAnalysisInterpreter } from './analysis-interpreter';
import type { AnalysisInterpreter } from './ai.types';
import type { AiRunSelection, AiSettingsService, ResolvedAiRun } from './ai-settings.service';
import type { GeminiBudget } from './gemini-budget';
import { GeminiJsonGeneratorAdapter } from './gemini-json-generator';
import { OpenAiCompatibleJsonGenerator } from './openai-compatible-json-generator';

export interface AiInterpreterResolver {
  resolve(
    userId: string,
    selection?: AiRunSelection,
  ): Promise<{ primary: AnalysisInterpreter; fallback?: AnalysisInterpreter }>;
}

export function buildInterpreter(run: ResolvedAiRun, budget: GeminiBudget): AnalysisInterpreter {
  if (run.provider === 'gemini') {
    const client = run.usesServerKey ? genai : new GoogleGenAI({ apiKey: run.apiKey });
    return new GeminiAnalysisInterpreter(
      new GeminiJsonGeneratorAdapter(
        client,
        run.model,
        run.usesServerKey ? budget : undefined,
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
  ) {}

  async resolve(
    userId: string,
    selection?: AiRunSelection,
  ): Promise<{ primary: AnalysisInterpreter; fallback?: AnalysisInterpreter }> {
    const run = await this.settings.resolveRun(userId, selection);
    const primary = buildInterpreter(run, this.budget);
    if (run.usesServerKey) return { primary };
    return {
      primary,
      fallback: buildInterpreter(this.settings.serverGeminiRun(), this.budget),
    };
  }
}
