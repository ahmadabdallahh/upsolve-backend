import { AIProviderError, AnalysisError } from '../../utils/application-error';
import type { AnalysisInterpreter, AnalysisSections } from '../ai/ai.types';
import type { AiReportProvider } from '../ai/model-catalog';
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

export interface AiInterpreterRun {
  primary: AnalysisInterpreter;
  fallback?: AnalysisInterpreter;
}

export interface SectionRunResult {
  interpretations: AnalysisSections;
  provider: AiReportProvider;
  model: string;
  promptVersion: '1.1.0';
}

interface SectionRunState {
  outputs: Partial<Record<AnalysisSectionName, unknown>>;
  completed: Set<AnalysisSectionName>;
  started: Set<AnalysisSectionName>;
  maxProgress: number;
  model?: string;
  provider?: AiReportProvider;
}

export class AnalysisSectionRunner {
  constructor(private readonly interpreter: AnalysisInterpreter) {}

  async run(
    deterministic: DeterministicAnalysis,
    signal: AbortSignal,
    events: Pick<AnalysisEvents, 'progress' | 'section'>,
    onSection: (section: AnalysisSectionName | undefined) => void,
    interpreters?: AiInterpreterRun,
  ): Promise<SectionRunResult> {
    const primary = interpreters?.primary ?? this.interpreter;
    const state: SectionRunState = {
      outputs: {},
      completed: new Set(),
      started: new Set(),
      maxProgress: 0,
    };
    const progressEvents = clampProgress(events, state);
    try {
      return await this.runWith(primary, deterministic, signal, progressEvents, onSection, state);
    } catch (error) {
      const fallback = interpreters?.fallback;
      if (!fallback || signal.aborted || !(error instanceof AIProviderError)) throw error;
      onSection(undefined);
      return this.runWith(fallback, deterministic, signal, progressEvents, onSection, state);
    }
  }

  private async runWith(
    interpreter: AnalysisInterpreter,
    deterministic: DeterministicAnalysis,
    signal: AbortSignal,
    events: Pick<AnalysisEvents, 'progress' | 'section'>,
    onSection: (section: AnalysisSectionName | undefined) => void,
    state: SectionRunState,
  ): Promise<SectionRunResult> {
    const inputs = createSectionInputs(deterministic);
    let attemptModel: string | undefined;
    let attemptProvider: AiReportProvider | undefined;

    for (const { section, started, completed } of SECTION_ORDER) {
      if (state.completed.has(section)) continue;
      onSection(section);
      if (!state.started.has(section)) {
        state.started.add(section);
        events.progress({
          stage: 'ai_section_started',
          progress: started,
          message: 'Generating an AI interpretation',
          section,
        });
      }
      const generated = await interpreter.generateSection(section, inputs[section], signal);
      if (attemptModel && (attemptModel !== generated.model || attemptProvider !== generated.provider)) {
        throw new AIProviderError('AI_MODEL_VERSION_CHANGED', 502, false);
      }
      attemptModel = generated.model;
      attemptProvider = generated.provider;
      state.outputs[section] = generated.content;
      state.completed.add(section);
      state.model = generated.model;
      state.provider = generated.provider;
      events.progress({
        stage: 'ai_section_completed',
        progress: completed,
        message: 'AI interpretation ready',
        section,
      });
      events.section(section, generated.content);
      onSection(undefined);
    }

    if (!state.model || !state.provider) throw new AnalysisError('AI_OUTPUT_MISSING');
    return {
      interpretations: {
        performance: outputSchemas.performance.parse(state.outputs.performance),
        topics: outputSchemas.topics.parse(state.outputs.topics),
        difficulty: outputSchemas.difficulty.parse(state.outputs.difficulty),
        consistency: outputSchemas.consistency.parse(state.outputs.consistency),
        recommendations: outputSchemas.recommendations.parse(state.outputs.recommendations),
      },
      provider: state.provider,
      model: state.model,
      promptVersion: '1.1.0',
    };
  }
}

function clampProgress(
  events: Pick<AnalysisEvents, 'progress' | 'section'>,
  state: SectionRunState,
): Pick<AnalysisEvents, 'progress' | 'section'> {
  return {
    ...events,
    progress: (event) => {
      state.maxProgress = Math.max(state.maxProgress, event.progress);
      events.progress({ ...event, progress: state.maxProgress });
    },
  };
}
