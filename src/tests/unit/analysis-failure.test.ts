import { toAnalysisFailure } from '../../modules/analysis/analysis.failure';
import {
  AIProviderError,
  CodeforcesError,
  DatabaseError,
  HttpError,
} from '../../utils/application-error';

describe('toAnalysisFailure retryability', () => {
  it('marks 5xx HttpErrors retryable and 4xx not retryable', () => {
    expect(toAnalysisFailure(new HttpError(503, 'CODEFORCES_BUSY', 'busy'))).toMatchObject({
      code: 'CODEFORCES_BUSY',
      retryable: true,
      stage: 'analysis_failed',
    });
    expect(toAnalysisFailure(new HttpError(504, 'CODEFORCES_TIMEOUT', 'timeout'))).toMatchObject({
      retryable: true,
    });
    expect(toAnalysisFailure(new DatabaseError())).toMatchObject({
      code: 'DATABASE_ERROR',
      retryable: true,
    });
    expect(toAnalysisFailure(new CodeforcesError('CODEFORCES_UNAVAILABLE', 502))).toMatchObject({
      code: 'CODEFORCES_UNAVAILABLE',
      retryable: true,
    });
    expect(toAnalysisFailure(new HttpError(422, 'ANALYSIS_SELECTION_EMPTY', 'empty'))).toMatchObject({
      code: 'ANALYSIS_SELECTION_EMPTY',
      retryable: false,
    });
    expect(toAnalysisFailure(new CodeforcesError('CODEFORCES_PROFILE_NOT_FOUND', 404))).toMatchObject({
      retryable: false,
    });
  });

  it('keeps provider-specific retryability and section classification', () => {
    expect(toAnalysisFailure(new AIProviderError('AI_RATE_LIMITED', 429, false), 'topics')).toEqual({
      code: 'AI_RATE_LIMITED',
      message: 'Analysis could not be completed.',
      retryable: false,
      stage: 'ai_section_failed',
      section: 'topics',
    });
    expect(toAnalysisFailure(new AIProviderError('AI_PROVIDER_UNAVAILABLE', 502, true))).toMatchObject({
      retryable: true,
      stage: 'analysis_failed',
    });
  });
});
