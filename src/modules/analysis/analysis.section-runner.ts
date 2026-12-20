import { AIProviderError, AnalysisError } from '../../utils/application-error';
import type { AnalysisInterpreter, AnalysisSections } from '../ai/ai.types';
import type { AiReportProvider } from '../ai/model-catalog';
import { createSectionInputs } from '../ai/section-inputs';
import type { AnalysisSectionName } from '../ai/section-schemas';
import { outputSchemas } from '../ai/section-schemas';
import type { DeterministicAnalysis } from './engine/analysis.types';
import type { AnalysisEvents } from './analysis.events';
import type { AnalysisSectionCheckpoint } from './analysis.checkpoint';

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

export interface SectionRunnerCheckpointOptions {
  initial?: AnalysisSectionCheckpoint;
  onCheckpoint?: (checkpoint: AnalysisSectionCheckpoint) => Promise<void> | void;
}

interface SectionRunState {
  outputs: Partial<Record<AnalysisSectionName, unknown>>;
  completed: Set<AnalysisSectionName>;
  started: Set<AnalysisSectionName>;
  completedProgress: Set<AnalysisSectionName>;
  emitted: Set<AnalysisSectionName>;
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
    onSection: (section: AnalysisSectionName | undefined) => void | Promise<void>,
    interpreters?: AiInterpreterRun,
    checkpoint?: SectionRunnerCheckpointOptions,
  ): Promise<SectionRunResult> {
    const primary = interpreters?.primary ?? this.interpreter;
    const initialOutputs = checkpoint?.initial?.outputs ?? {};
    const state: SectionRunState = {
      outputs: { ...initialOutputs },
      completed: new Set(
        SECTION_ORDER
          .map(({ section }) => section)
          .filter((section) => initialOutputs[section] !== undefined),
      ),
      started: new Set(),
      completedProgress: new Set(),
      emitted: new Set(),
      maxProgress: 0,
      ...(checkpoint?.initial?.model ? { model: checkpoint.initial.model } : {}),
      ...(checkpoint?.initial?.provider ? { provider: checkpoint.initial.provider } : {}),
    };
    emitCheckpointedSections(events, state);
    const progressEvents = clampProgress(events, state);
    try {
      return await this.runWith(primary, deterministic, signal, progressEvents, onSection, state, checkpoint);
    } catch (error) {
      if (signal.aborted || !(error instanceof AIProviderError)) throw error;
      const fallback = interpreters?.fallback;
      if (fallback) {
        await onSection(undefined);
        // Discard primary outputs/checkpoints/SSE state so report metadata and events match the fallback.
        resetForFallback(state);
        try {
          await checkpoint?.onCheckpoint?.({ outputs: {} });
          return await this.runWith(fallback, deterministic, signal, progressEvents, onSection, state, checkpoint);
        } catch (fallbackError) {
          if (signal.aborted || !(fallbackError instanceof AIProviderError)) throw fallbackError;
          if (!isQuotaExhausted(fallbackError)) throw fallbackError;
          await onSection(undefined);
          return emitDeterministicFallback(deterministic, progressEvents, state, checkpoint);
        }
      }
      if (!isQuotaExhausted(error)) throw error;
      await onSection(undefined);
      return emitDeterministicFallback(deterministic, progressEvents, state, checkpoint);
    }
  }

  private async runWith(
    interpreter: AnalysisInterpreter,
    deterministic: DeterministicAnalysis,
    signal: AbortSignal,
    events: Pick<AnalysisEvents, 'progress' | 'section'>,
    onSection: (section: AnalysisSectionName | undefined) => void | Promise<void>,
    state: SectionRunState,
    checkpoint?: SectionRunnerCheckpointOptions,
  ): Promise<SectionRunResult> {
    const inputs = createSectionInputs(deterministic);
    let attemptModel: string | undefined;
    let attemptProvider: AiReportProvider | undefined;

    for (const { section, started, completed } of SECTION_ORDER) {
      if (state.completed.has(section)) continue;
      await onSection(section);
      signal.throwIfAborted();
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
      if (!state.completedProgress.has(section)) {
        state.completedProgress.add(section);
        events.progress({
          stage: 'ai_section_completed',
          progress: completed,
          message: 'AI interpretation ready',
          section,
        });
      }
      if (!state.emitted.has(section)) {
        state.emitted.add(section);
        events.section(section, generated.content);
      }
      await checkpoint?.onCheckpoint?.({
        outputs: { ...state.outputs },
        ...(state.model ? { model: state.model } : {}),
        ...(state.provider ? { provider: state.provider } : {}),
      });
      await onSection(undefined);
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

function isQuotaExhausted(error: AIProviderError): boolean {
  return error.code === 'AI_BUDGET_EXCEEDED' || error.code === 'AI_USER_BUDGET_EXCEEDED';
}

function emitCheckpointedSections(
  events: Pick<AnalysisEvents, 'progress' | 'section'>,
  state: SectionRunState,
): void {
  for (const { section, started, completed } of SECTION_ORDER) {
    if (!state.completed.has(section)) continue;
    state.started.add(section);
    state.completedProgress.add(section);
    state.emitted.add(section);
    events.progress({
      stage: 'ai_section_started',
      progress: started,
      message: 'Generating an AI interpretation',
      section,
    });
    events.progress({
      stage: 'ai_section_completed',
      progress: completed,
      message: 'AI interpretation ready',
      section,
    });
    events.section(section, state.outputs[section]);
  }
}

function resetForFallback(state: SectionRunState): void {
  state.outputs = {};
  state.completed.clear();
  state.started.clear();
  state.completedProgress.clear();
  state.emitted.clear();
  state.maxProgress = 0;
  state.model = undefined;
  state.provider = undefined;
}

async function emitDeterministicFallback(
  deterministic: DeterministicAnalysis,
  events: Pick<AnalysisEvents, 'progress' | 'section'>,
  state: SectionRunState,
  checkpoint?: SectionRunnerCheckpointOptions,
): Promise<SectionRunResult> {
  resetForFallback(state);
  const result = deterministicFallback(deterministic);
  state.model = result.model;
  state.provider = result.provider;
  for (const { section, started, completed } of SECTION_ORDER) {
    state.outputs[section] = result.interpretations[section];
    state.completed.add(section);
    state.started.add(section);
    state.completedProgress.add(section);
    state.emitted.add(section);
    events.progress({
      stage: 'ai_section_started',
      progress: started,
      message: 'Generating deterministic interpretations',
      section,
    });
    events.progress({
      stage: 'ai_section_completed',
      progress: completed,
      message: 'Deterministic interpretation ready',
      section,
    });
    events.section(section, result.interpretations[section]);
  }
  await checkpoint?.onCheckpoint?.({
    outputs: { ...state.outputs },
    model: result.model,
    provider: result.provider,
  });
  return result;
}

function deterministicFallback(deterministic: DeterministicAnalysis): SectionRunResult {
  return {
    interpretations: buildDeterministicSections(deterministic),
    provider: 'deterministic',
    model: 'deterministic-fallback',
    promptVersion: '1.1.0',
  };
}

export function buildDeterministicSections(
  deterministic: DeterministicAnalysis,
): AnalysisSections {
  const inputs = createSectionInputs(deterministic);
  const summary = 'AI quota was exhausted; this report uses deterministic metrics only.';

  const hasPerformanceData = inputs.performance.activityMetrics.submissionCount > 0
    || inputs.performance.performanceMetrics.contestCount > 0;
  const performanceObservations = !hasPerformanceData
    ? []
    : inputs.performance.activityMetrics.submissionCount > 0
      ? [{
        metricPath: 'activityMetrics.submissionCount',
        observation: `Submissions counted: ${inputs.performance.activityMetrics.submissionCount}.`,
      }]
      : [{
        metricPath: 'performanceMetrics.contestCount',
        observation: `Contests counted: ${inputs.performance.performanceMetrics.contestCount}.`,
      }];

  const hasConsistencyData = inputs.consistency.consistencyMetrics.observedDays > 0;
  const consistencyObservations = hasConsistencyData
    ? [{
      metricPath: 'consistencyMetrics.observedDays',
      observation: `Observed days counted: ${inputs.consistency.consistencyMetrics.observedDays}.`,
    }]
    : [];

  const strengths = new Set(inputs.topics.strengths.map(({ tag }) => tag));
  const weaknesses = new Set(inputs.topics.weaknesses.map(({ tag }) => tag));
  const topicStats = [...new Map(
    inputs.topics.topicStatistics.map((statistic) => [statistic.tag, statistic]),
  ).values()];
  const hasTopicEvidence = inputs.topics.overallSolveRate !== null
    && topicStats.some(({ uniqueProblemsAttempted }) => uniqueProblemsAttempted >= 5);
  const orderedTopicStats = hasTopicEvidence
    ? [
      ...topicStats.filter(({ uniqueProblemsAttempted }) => uniqueProblemsAttempted >= 5),
      ...topicStats.filter(({ uniqueProblemsAttempted }) => uniqueProblemsAttempted < 5),
    ]
    : topicStats;
  const topics = {
    summary,
    insights: orderedTopicStats.slice(0, 8).map((statistic) => ({
      tag: statistic.tag,
      classification: strengths.has(statistic.tag)
        ? 'strength' as const
        : weaknesses.has(statistic.tag)
          ? 'growth_area' as const
          : statistic.uniqueProblemsAttempted < 5 || inputs.topics.overallSolveRate === null
            ? 'insufficient_data' as const
            : 'mixed' as const,
      explanation: `Deterministic result: ${statistic.uniqueProblemsSolved} of ${statistic.uniqueProblemsAttempted} problems solved.`,
    })),
  };

  const buckets = [...new Map(
    inputs.difficulty.difficultyStatistics.map((bucket) => [bucket.label, bucket]),
  ).values()];
  const difficulty = {
    summary,
    insights: buckets.slice(0, 8).map((bucket) => ({
      bucket: bucket.label,
      classification: 'mixed' as const,
      explanation: `Deterministic result: ${bucket.solvedProblems} of ${bucket.attemptedProblems} problems solved.`,
    })),
  };

  return {
    performance: { summary, observations: performanceObservations },
    topics,
    difficulty,
    consistency: { summary, observations: consistencyObservations },
    recommendations: { items: [] },
  };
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
