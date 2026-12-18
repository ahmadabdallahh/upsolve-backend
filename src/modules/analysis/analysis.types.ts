import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import type { AnalysisSelection } from './analysis.selection';

export type AnalysisStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface AnalysisRecord {
  id: string;
  userId: string;
  codeforcesUsername: string;
  selection: AnalysisSelection | null;
  status: AnalysisStatus;
  fullContent: unknown | null;
  errorCode: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface AnalysisListFilters {
  status?: AnalysisStatus;
  handle?: string;
}

export type BulkDeleteOutcome = 'deleted' | 'not_found' | 'processing';

export type AnalysisHistoryEntry = Omit<AnalysisRecord, 'fullContent'>;

export interface AnalysisCursor {
  createdAt: string;
  id: string;
}

export interface CreateAnalysisResult {
  record: AnalysisRecord;
  created: boolean;
}

export interface AnalysisShareRecord {
  analysisId: string;
  token: string;
  createdAt: string;
}

export interface AnalysisShareRepository {
  createOrGet(analysisId: string, token: string): Promise<AnalysisShareRecord>;
  revoke(analysisId: string): Promise<void>;
  findByToken(token: string): Promise<AnalysisRecord | null>;
}

export interface AnalysisRepository {
  createAndStart(
    userId: string,
    codeforcesUsername: string,
    idempotencyKey?: string,
    selection?: AnalysisSelection,
  ): Promise<CreateAnalysisResult | null>;
  markCancelled(analysisId: string, userId: string): Promise<void>;
  markFailed(analysisId: string, userId: string, errorCode: string): Promise<void>;
  complete(analysisId: string, userId: string, report: AnalysisReportV1, signal?: AbortSignal): Promise<string>;
  listOwned(
    userId: string,
    limit: number,
    cursor?: AnalysisCursor,
    filters?: AnalysisListFilters,
  ): Promise<{ entries: AnalysisHistoryEntry[]; hasMore: boolean }>;
  findOwned(analysisId: string, userId: string): Promise<AnalysisRecord | null>;
  deleteOwned(analysisId: string, userId: string): Promise<'deleted' | 'not_found' | 'processing'>;
  bulkDeleteOwned(userId: string, analysisIds: string[]): Promise<BulkDeleteOutcome>;
  createRetry(userId: string, original: AnalysisRecord, idempotencyKey?: string): Promise<CreateAnalysisResult | null>;
  cancelActive(analysisId: string, userId: string): Promise<'cancelled' | 'not_found' | 'conflict'>;
  findOwnerEmail(userId: string): Promise<string | null>;
  findSavedHandle(userId: string): Promise<string | null>;
  recoverStale(): Promise<AnalysisRecord[]>;
}
