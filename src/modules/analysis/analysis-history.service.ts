import { ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import { decodeJsonCursor, encodeJsonCursor } from '../../utils/json-cursor';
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
  AnalysisExportResult,
  AnalysisHistoryItem,
  AnalysisListOptions,
  AnalysisView,
  AnalysisVisualizations,
} from './analysis-report-access';

export * from './analysis-report-access';

const cursorSchema = z.strictObject({
  createdAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
});

export class AnalysisHistoryService {
  constructor(private readonly repository: AnalysisRepository) {}

  async list(userId: string, options: AnalysisListOptions): Promise<{
    analyses: AnalysisHistoryItem[];
    nextCursor: string | null;
  }> {
    const cursor = options.cursor ? decodeCursor(options.cursor) : undefined;
    const page = await this.repository.listOwned(userId, options.limit, cursor);
    const next = page.hasMore ? page.entries.at(-1) : undefined;
    return {
      analyses: page.entries.map(toHistoryItem),
      nextCursor: next ? encodeCursor({ createdAt: next.createdAt, id: next.id }) : null,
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
    format: 'markdown' | 'csv',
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

  private async findOwned(userId: string, analysisId: string): Promise<AnalysisRecord> {
    const analysis = await this.repository.findOwned(analysisId, userId);
    if (!analysis) throw new NotFoundError();
    return analysis;
  }
}

function decodeCursor(cursor: string): AnalysisCursor {
  return decodeJsonCursor(cursor, cursorSchema, 'The analysis cursor is invalid.', (value) => ({
    createdAt: value.createdAt,
    id: value.id,
  }));
}

function encodeCursor(cursor: AnalysisCursor): string {
  return encodeJsonCursor({ createdAt: cursor.createdAt, id: cursor.id });
}
