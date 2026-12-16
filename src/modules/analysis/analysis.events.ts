import type { AnalysisSectionName } from '../ai/section-schemas';
import type { AnalysisProgressStage, AnalysisFailurePayload } from './streaming/sse.types';

export interface AnalysisEvents {
  progress(event: {
    stage: AnalysisProgressStage;
    progress: number;
    message: string;
    section?: AnalysisSectionName;
  }): void;
  section(section: AnalysisSectionName, output: unknown): void;
  complete(event: { analysisId: string; completedAt: string; reportUrl: string }): void;
  error(payload: AnalysisFailurePayload): void;
}

export const NOOP_ANALYSIS_EVENTS: AnalysisEvents = {
  progress: () => {},
  section: () => {},
  complete: () => {},
  error: () => {},
};
