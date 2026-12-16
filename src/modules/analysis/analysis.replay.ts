import { setTimeout as sleep } from 'node:timers/promises';
import type { AnalysisEvents } from './analysis.events';
import type { AnalysisRecord, AnalysisRepository } from './analysis.types';

export async function replayAnalysis(
  record: AnalysisRecord,
  userId: string,
  signal: AbortSignal,
  events: AnalysisEvents,
  repository: Pick<AnalysisRepository, 'findOwned'>,
): Promise<void> {
  let current = record;
  while (!signal.aborted) {
    if (current.status === 'completed') {
      events.complete({
        analysisId: current.id,
        completedAt: current.completedAt ?? current.createdAt,
        reportUrl: `/api/v1/analyses/${current.id}`,
      });
      return;
    }
    if (current.status === 'failed' || current.status === 'cancelled') {
      events.error({
        code: current.status === 'cancelled' ? 'ANALYSIS_CANCELLED' : current.errorCode ?? 'ANALYSIS_FAILED',
        message: 'Analysis could not be completed.',
        retryable: false,
        stage: 'analysis_failed',
      });
      return;
    }
    try {
      await sleep(1_000, undefined, { signal });
    } catch {
      return;
    }
    const latest = await repository.findOwned(current.id, userId);
    if (!latest) {
      events.error({
        code: 'ANALYSIS_FAILED',
        message: 'Analysis could not be completed.',
        retryable: false,
        stage: 'analysis_failed',
      });
      return;
    }
    current = latest;
  }
}
