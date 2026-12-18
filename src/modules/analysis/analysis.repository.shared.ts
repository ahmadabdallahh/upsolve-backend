import type { PoolClient } from 'pg';
import type { AnalysisRecord } from './analysis.types';
import type { AnalysisRecordRow } from './analysis.mapper';
import { toAnalysisRecord, toIsoString } from './analysis.mapper';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';

export const ANALYSIS_RECORD_COLUMNS = `id, user_id, codeforces_username, selection, status, full_content,
  error_code, started_at, completed_at, created_at`;
export const RECORD_COLUMNS = ANALYSIS_RECORD_COLUMNS;

export async function findByIdempotencyKey(
  client: PoolClient,
  userId: string,
  idempotencyKey: string,
): Promise<AnalysisRecordRow | null> {
  const result = await client.query<AnalysisRecordRow>(
    `SELECT ${RECORD_COLUMNS}
     FROM analyses WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, idempotencyKey],
  );
  return result.rows[0] ?? null;
}

export async function startInserted(
  client: PoolClient,
  id: string,
  userId: string,
): Promise<AnalysisRecord | null> {
  const started = await client.query<AnalysisRecordRow>(
    `UPDATE analyses SET status = 'processing', started_at = NOW()
     WHERE id = $1 AND user_id = $2 AND status = 'pending'
     RETURNING ${RECORD_COLUMNS}`,
    [id, userId],
  );
  return started.rows[0] ? toAnalysisRecord(started.rows[0]) : null;
}

export async function updateCompleted(
  client: PoolClient,
  analysisId: string,
  userId: string,
  report: AnalysisReportV1,
) {
  return client.query<{ completed_at: Date | string }>(
    `UPDATE analyses
     SET status = 'completed', full_content = $3::jsonb, completed_at = NOW()
     WHERE id = $1 AND user_id = $2 AND status = 'processing'
     RETURNING completed_at`,
    [analysisId, userId, JSON.stringify(report)],
  );
}

export function completedAtFrom(row: { completed_at: Date | string } | undefined): string | null {
  return row ? toIsoString(row.completed_at) : null;
}
