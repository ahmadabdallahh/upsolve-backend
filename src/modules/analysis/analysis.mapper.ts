import type { AnalysisRecord } from './analysis.types';
import { analysisSelectionSchema } from './analysis.selection';
import { parseAnalysisCheckpoint } from './analysis.checkpoint';

export interface AnalysisRecordRow {
  id: string;
  user_id: string;
  codeforces_username: string;
  selection: unknown | null;
  status: AnalysisRecord['status'];
  full_content: unknown | null;
  error_code: string | null;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  section_checkpoint?: unknown | null;
}

export function toAnalysisRecord(row: AnalysisRecordRow): AnalysisRecord {
  const checkpoint = parseAnalysisCheckpoint(row.section_checkpoint);
  return {
    id: row.id,
    userId: row.user_id,
    codeforcesUsername: row.codeforces_username,
    selection: row.selection == null ? null : analysisSelectionSchema.parse(row.selection),
    status: row.status,
    fullContent: row.full_content,
    errorCode: row.error_code,
    startedAt: toIsoString(row.started_at),
    completedAt: toIsoString(row.completed_at),
    createdAt: toIsoString(row.created_at),
    ...(checkpoint ? { sectionCheckpoint: checkpoint } : {}),
  };
}

export function toIsoString(value: Date | string): string;
export function toIsoString(value: Date | string | null): string | null;
export function toIsoString(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
