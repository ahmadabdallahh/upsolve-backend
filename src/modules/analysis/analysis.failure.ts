import { AIProviderError, CodeforcesError } from '../../utils/application-error';
import type { AnalysisSectionName } from '../ai/section-schemas';
import type { AnalysisFailurePayload } from './streaming/sse.types';

export function toAnalysisFailure(error: unknown, section?: AnalysisSectionName): AnalysisFailurePayload {
  const isAiError = error instanceof AIProviderError;
  const isCodeforcesError = error instanceof CodeforcesError;
  return {
    code: isAiError || isCodeforcesError ? error.code : 'ANALYSIS_FAILED',
    message: 'Analysis could not be completed.',
    retryable: isAiError ? error.retryable : isCodeforcesError ? error.status >= 500 : false,
    stage: section ? 'ai_section_failed' : 'analysis_failed',
    ...(section ? { section } : {}),
  };
}
