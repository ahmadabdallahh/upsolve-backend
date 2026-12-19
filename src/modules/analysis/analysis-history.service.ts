import { ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import { decodeBoundCursor, encodeBoundCursor } from '../../utils/json-cursor';
import { z } from 'zod';
import type {
  AnalysisCursor,
  AnalysisRecord,
  AnalysisRepository,
} from './analysis.types';
import {
  buildAnalysisExport,
  buildAnalysisVisualizations,
  parseStoredReport,
  toAnalysisView,
  toHistoryItem,
} from './analysis-report-access';
import type {
  AnalysisExportFormat,
  AnalysisExportResult,
  AnalysisHistoryItem,
  AnalysisListOptions,
  AnalysisView,
  AnalysisVisualizations,
} from './analysis-report-access';
import { compareReports } from './analysis.compare';
import type { ReportComparison } from './analysis.compare';
import type { AnalysisSelection } from './analysis.selection';

export * from './analysis-report-access';

export interface AnalysisCompareEndpointSummary {
  analysisId: string;
  codeforcesUsername: string;
  createdAt: string;
  selection: AnalysisSelection | null;
  schemaVersion: string;
  metricVersion: string;
}

export interface AnalysisCompareResult extends ReportComparison {
  base: AnalysisCompareEndpointSummary;
  target: AnalysisCompareEndpointSummary;
}

const cursorSchema = z.strictObject({
  createdAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
  f: z.string().min(1),
});

export class AnalysisHistoryService {
  constructor(private readonly repository: AnalysisRepository) {}

  async list(userId: string, options: AnalysisListOptions): Promise<{
    analyses: AnalysisHistoryItem[];
    nextCursor: string | null;
  }> {
    const handle = options.handle?.trim();
    const boundFilters = {
      status: options.status ?? null,
      handle: handle && handle.length > 0 ? handle.toLowerCase() : null,
    };
    const cursor = options.cursor ? decodeCursor(options.cursor, boundFilters) : undefined;
    const filters = options.status !== undefined || (handle !== undefined && handle.length > 0)
      ? { status: options.status, handle: handle || undefined }
      : undefined;
    const page = filters
      ? await this.repository.listOwned(userId, options.limit, cursor, filters)
      : await this.repository.listOwned(userId, options.limit, cursor);
    const next = page.hasMore ? page.entries.at(-1) : undefined;
    return {
      analyses: page.entries.map(toHistoryItem),
      nextCursor: next ? encodeCursor({ createdAt: next.createdAt, id: next.id }, boundFilters) : null,
    };
  }

  async compare(
    userId: string,
    baseId: string,
    targetId: string,
  ): Promise<AnalysisCompareResult> {
    if (baseId === targetId) {
      throw new HttpError(422, 'VALIDATION_ERROR', 'baseId and targetId must be different.');
    }
    const [base, target] = await Promise.all([
      this.repository.findOwned(baseId, userId),
      this.repository.findOwned(targetId, userId),
    ]);
    if (!base || !target) throw new NotFoundError();
    if (base.status !== 'completed' || target.status !== 'completed') {
      throw new HttpError(409, 'ANALYSIS_NOT_COMPLETED', 'The analysis is not complete.');
    }
    if (base.codeforcesUsername.toLowerCase() !== target.codeforcesUsername.toLowerCase()) {
      throw new HttpError(422, 'COMPARE_HANDLE_MISMATCH', 'Both analyses must use the same Codeforces handle.');
    }
    const comparableVersions = compareStoredVersions(base.fullContent, target.fullContent);
    if (comparableVersions === false) {
      throw new HttpError(422, 'COMPARE_INCOMPATIBLE', 'The analyses use incompatible report versions.');
    }
    const baseReport = parseStoredReport(base.fullContent);
    const targetReport = parseStoredReport(target.fullContent);
    if (baseReport.schemaVersion !== targetReport.schemaVersion
      || baseReport.metadata.metricVersion !== targetReport.metadata.metricVersion) {
      throw new HttpError(422, 'COMPARE_INCOMPATIBLE', 'The analyses use incompatible report versions.');
    }
    return {
      base: toCompareSummary(base, baseReport),
      target: toCompareSummary(target, targetReport),
      ...compareReports(baseReport, targetReport),
    };
  }

  async get(userId: string, analysisId: string): Promise<AnalysisView> {
    const analysis = await this.findOwned(userId, analysisId);
    if (analysis.status !== 'completed') return toAnalysisView(analysis, null);
    const report = parseStoredReport(analysis.fullContent);
    return toAnalysisView(analysis, report);
  }

  async status(userId: string, analysisId: string): Promise<AnalysisHistoryItem & { errorCode: string | null }> {
    const analysis = await this.findOwned(userId, analysisId);
    return { ...toHistoryItem(analysis), errorCode: analysis.errorCode };
  }

  async export(
    userId: string,
    analysisId: string,
    format: AnalysisExportFormat,
  ): Promise<AnalysisExportResult> {
    const analysis = await this.findOwned(userId, analysisId);
    if (analysis.status !== 'completed') {
      throw new HttpError(409, 'ANALYSIS_NOT_COMPLETED', 'The analysis is not complete.');
    }
    const report = parseStoredReport(analysis.fullContent);
    return buildAnalysisExport(analysisId, format, report);
  }

  async visualizations(userId: string, analysisId: string): Promise<AnalysisVisualizations> {
    const analysis = await this.findOwned(userId, analysisId);
    if (analysis.status !== 'completed') {
      throw new HttpError(409, 'ANALYSIS_NOT_COMPLETED', 'The analysis is not complete.');
    }

    const report = parseStoredReport(analysis.fullContent);
    return buildAnalysisVisualizations(analysisId, report);
  }

  async delete(userId: string, analysisId: string): Promise<void> {
    const result = await this.repository.deleteOwned(analysisId, userId);
    if (result === 'not_found') throw new NotFoundError();
    if (result === 'processing') throw new ConflictError('ANALYSIS_IN_PROGRESS');
  }

  async bulkDelete(userId: string, analysisIds: string[]): Promise<string[]> {
    const result = await this.repository.bulkDeleteOwned(userId, analysisIds);
    if (result === 'not_found') throw new NotFoundError();
    if (result === 'processing') throw new ConflictError('ANALYSIS_IN_PROGRESS');
    return [...analysisIds];
  }

  private async findOwned(userId: string, analysisId: string): Promise<AnalysisRecord> {
    const analysis = await this.repository.findOwned(analysisId, userId);
    if (!analysis) throw new NotFoundError();
    return analysis;
  }
}

function toCompareSummary(
  analysis: AnalysisRecord,
  report: ReturnType<typeof parseStoredReport>,
): AnalysisCompareEndpointSummary {
  return {
    analysisId: analysis.id,
    codeforcesUsername: analysis.codeforcesUsername,
    createdAt: analysis.createdAt,
    selection: analysis.selection ?? report.metadata.selection ?? null,
    schemaVersion: report.schemaVersion,
    metricVersion: report.metadata.metricVersion,
  };
}

function compareStoredVersions(baseContent: unknown, targetContent: unknown): boolean | null {
  const base = extractStoredVersion(baseContent);
  const target = extractStoredVersion(targetContent);
  if (!base || !target) return null;
  if (base.schemaVersion !== undefined
    && target.schemaVersion !== undefined
    && base.schemaVersion !== target.schemaVersion) return false;
  if (base.metricVersion !== undefined
    && target.metricVersion !== undefined
    && base.metricVersion !== target.metricVersion) return false;
  return true;
}

function extractStoredVersion(
  content: unknown,
): { schemaVersion?: string; metricVersion?: string } | null {
  if (typeof content !== 'object' || content === null || Array.isArray(content)) return null;
  const record = content as { schemaVersion?: unknown; metadata?: unknown };
  const schemaVersion = typeof record.schemaVersion === 'string' ? record.schemaVersion : undefined;
  const metadata = typeof record.metadata === 'object' && record.metadata !== null
    && !Array.isArray(record.metadata)
    ? record.metadata as { metricVersion?: unknown }
    : undefined;
  const metricVersion = typeof metadata?.metricVersion === 'string'
    ? metadata.metricVersion
    : undefined;
  if (schemaVersion === undefined && metricVersion === undefined) return null;
  return { schemaVersion, metricVersion };
}

function decodeCursor(cursor: string, filters: unknown): AnalysisCursor {
  return decodeBoundCursor<AnalysisCursor>(cursor, cursorSchema, 'The analysis cursor is invalid.', (value) => ({
    createdAt: value.createdAt,
    id: value.id,
  }), filters);
}

function encodeCursor(cursor: AnalysisCursor, filters: unknown): string {
  return encodeBoundCursor({ createdAt: cursor.createdAt, id: cursor.id }, filters);
}
