import type { DeterministicAnalysis } from '../analysis/engine/analysis.types';
import type { z } from 'zod';
import type { AiReportProvider } from './model-catalog';
import type { AnalysisSectionName, outputSchemas } from './section-schemas';

export interface SectionInputs {
  performance: Pick<DeterministicAnalysis, 'activityMetrics' | 'performanceMetrics'>;
  topics: Pick<DeterministicAnalysis, 'topicStatistics' | 'strengths' | 'weaknesses'> & {
    overallSolveRate: number | null;
  };
  difficulty: Pick<DeterministicAnalysis, 'difficultyStatistics'> & {
    overallSolveRate: number | null;
  };
  consistency: Pick<DeterministicAnalysis, 'analysisWindow' | 'consistencyMetrics'>;
  recommendations: Pick<
    DeterministicAnalysis,
    'activityMetrics' | 'performanceMetrics' | 'topicStatistics' | 'difficultyStatistics'
      | 'consistencyMetrics' | 'strengths' | 'weaknesses'
  >;
}

export type SectionOutput<K extends AnalysisSectionName> =
  z.infer<(typeof outputSchemas)[K]>;

export interface GeneratedSection<K extends AnalysisSectionName> {
  content: SectionOutput<K>;
  provider: AiReportProvider;
  model: string;
  promptVersion: '1.1.0';
}

export interface AnalysisInterpreter {
  generateSection<K extends AnalysisSectionName>(
    section: K,
    input: SectionInputs[K],
    signal: AbortSignal,
  ): Promise<GeneratedSection<K>>;
}

export interface GeminiJsonResult {
  text: string | undefined;
  model: string;
  refund?: () => Promise<void>;
}

export interface GeminiJsonGenerator {
  readonly provider?: AiReportProvider;
  generateJson(
    prompt: string,
    schema: import('@google/genai').Schema,
    signal: AbortSignal,
  ): Promise<GeminiJsonResult>;
  refund?(): Promise<void>;
}

export type AnalysisSections = {
  [K in AnalysisSectionName]: SectionOutput<K>;
};
