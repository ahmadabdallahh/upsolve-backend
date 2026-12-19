import type { AnalysisSectionName } from '../ai/section-schemas';
import type { AiReportProvider } from '../ai/model-catalog';

export interface AnalysisSectionCheckpoint {
  outputs: Partial<Record<AnalysisSectionName, unknown>>;
  model?: string;
  provider?: AiReportProvider;
}

export function parseAnalysisCheckpoint(value: unknown): AnalysisSectionCheckpoint | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.outputs !== 'object' || candidate.outputs === null || Array.isArray(candidate.outputs)) {
    return null;
  }
  return {
    outputs: candidate.outputs as Partial<Record<AnalysisSectionName, unknown>>,
    ...(typeof candidate.model === 'string' ? { model: candidate.model } : {}),
    ...(typeof candidate.provider === 'string' ? { provider: candidate.provider as AiReportProvider } : {}),
  };
}
