import { AIProviderError, AnalysisError } from '../../utils/application-error';
import type { AnalysisInterpreter, AnalysisSections } from '../ai/ai.types';
import { createSectionInputs } from '../ai/section-inputs';
import type { AnalysisSectionName } from '../ai/section-schemas';
import { outputSchemas } from '../ai/section-schemas';
import type { DeterministicAnalysis } from './engine/analysis.types';
import type { AnalysisEvents } from './analysis.events';

const SECTION_ORDER = [
  { section: 'performance', started: 30, completed: 35 },
  { section: 'topics', started: 40, completed: 45 },
  { section: 'difficulty', started: 50, completed: 55 },
  { section: 'consistency', started: 60, completed: 65 },
  { section: 'recommendations', started: 70, completed: 75 },
] as const;

export class AnalysisSectionRunner {
  constructor(private readonly interpreter: AnalysisInterpreter) {}

  async run(
    deterministic: DeterministicAnalysis,
    signal: AbortSignal,
    events: Pick<AnalysisEvents, 'progress' | 'section'>,
    onSection: (section: AnalysisSectionName | undefined) => void,
  ): Promise<{ interpretations: AnalysisSections; model: string; promptVersion: '1.0.0' }> {
    const inputs = createSectionInputs(deterministic);
    const outputs: Partial<Record<AnalysisSectionName, unknown>> = {};
    let model: string | undefined;

    for (const { section, started, completed } of SECTION_ORDER) {
      onSection(section);
      events.progress({
        stage: 'ai_section_started',
        progress: started,
        message: 'Generating an AI interpretation',
        section,
      });
      const generated = await this.interpreter.generateSection(section, inputs[section], signal);
      if (model && model !== generated.model) {
        throw new AIProviderError('AI_MODEL_VERSION_CHANGED', 502, false);
      }
      model = generated.model;
      outputs[section] = generated.content;
      events.progress({
        stage: 'ai_section_completed',
        progress: completed,
        message: 'AI interpretation ready',
        section,
      });
      events.section(section, generated.content);
      onSection(undefined);
    }

    if (!model) throw new AnalysisError('AI_OUTPUT_MISSING');
    return {
      interpretations: {
        performance: outputSchemas.performance.parse(outputs.performance),
        topics: outputSchemas.topics.parse(outputs.topics),
        difficulty: outputSchemas.difficulty.parse(outputs.difficulty),
        consistency: outputSchemas.consistency.parse(outputs.consistency),
        recommendations: outputSchemas.recommendations.parse(outputs.recommendations),
      },
      model,
      promptVersion: '1.0.0',
    };
  }
}
