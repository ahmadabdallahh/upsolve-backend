import type { AnalysisFailurePayload } from './sse.types';

export class AnalysisFailure extends Error {
  constructor(readonly payload: AnalysisFailurePayload) {
    super(payload.message);
    this.name = 'AnalysisFailure';
  }
}

export class FailurePersistenceError extends Error {
  constructor() {
    super('Analysis failure state could not be persisted.');
    this.name = 'FailurePersistenceError';
  }
}
