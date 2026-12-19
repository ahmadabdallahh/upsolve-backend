import type { AnalysisSectionName } from '../../ai/section-schemas';

export type AnalysisProgressStage =
  | 'fetching_codeforces'
  | 'normalizing'
  | 'calculating_metrics'
  | 'ai_section_started'
  | 'ai_section_completed'
  | 'validating_report'
  | 'persisting';

export interface AnalysisFailurePayload {
  code: string;
  message: string;
  retryable: boolean;
  stage: 'analysis_failed' | 'ai_section_failed';
  section?: AnalysisSectionName;
  details?: unknown;
}

export type AnalysisSSEEvent =
  | { event: 'meta'; data: { analysisId: string; status: 'processing'; createdAt: string } }
  | {
    event: 'progress';
    data: {
      stage: AnalysisProgressStage;
      progress: number;
      message: string;
      section?: AnalysisSectionName;
    };
  }
  | { event: 'section'; data: { section: AnalysisSectionName; output: unknown } }
  | {
    event: 'complete';
    data: { analysisId: string; status: 'completed'; completedAt: string; reportUrl: string };
  }
  | { event: 'error'; data: AnalysisFailurePayload };
