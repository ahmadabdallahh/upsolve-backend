import type { AnalysisSectionName } from '../ai/section-schemas';
import { AI_PROVIDER_IDS, type AiProviderId, type AiReportProvider } from '../ai/model-catalog';

export interface AnalysisCheckpointSelection {
  provider: AiProviderId;
  model: string;
}

export interface AnalysisSectionCheckpoint {
  outputs: Partial<Record<AnalysisSectionName, unknown>>;
  model?: string;
  provider?: AiReportProvider;
  selection?: AnalysisCheckpointSelection;
}

function parseCheckpointSelection(value: unknown): AnalysisCheckpointSelection | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.provider !== 'string'
    || typeof candidate.model !== 'string'
    || candidate.model.trim() === ''
    || !AI_PROVIDER_IDS.includes(candidate.provider as AiProviderId)
  ) {
    return undefined;
  }
  return { provider: candidate.provider as AiProviderId, model: candidate.model };
}

export function parseAnalysisCheckpoint(value: unknown): AnalysisSectionCheckpoint | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.outputs !== 'object' || candidate.outputs === null || Array.isArray(candidate.outputs)) {
    return null;
  }
  const selection = parseCheckpointSelection(candidate.selection);
  return {
    outputs: candidate.outputs as Partial<Record<AnalysisSectionName, unknown>>,
    ...(typeof candidate.model === 'string' ? { model: candidate.model } : {}),
    ...(typeof candidate.provider === 'string' ? { provider: candidate.provider as AiReportProvider } : {}),
    ...(selection ? { selection } : {}),
  };
}
