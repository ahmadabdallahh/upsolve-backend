import { z } from 'zod';
import { AnalysisError, ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import type {
  AnalysisCursor,
  AnalysisHistoryEntry,
  AnalysisRecord,
  AnalysisRepository,
} from './analysis.types';
import { analysisReportV1Schema } from './engine/schemas/analysis-report.schema';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import { formatReportCsv, formatReportMarkdown } from './analysis-export';

const cursorSchema = z.strictObject({
  createdAt: z.string().datetime({ offset: true }),
  id: z.string().uuid(),
});

export interface AnalysisListOptions {
  limit: number;
  cursor?: string;
}

export type AnalysisHistoryItem = Pick<
  AnalysisHistoryEntry,
  'id' | 'codeforcesUsername' | 'status' | 'startedAt' | 'completedAt' | 'createdAt'
>;
export type AnalysisView = AnalysisHistoryItem & {
  errorCode: string | null;
  fullContent: AnalysisReportV1 | null;
};

export interface AnalysisExportResult {
  contentType: string;
  filename: string;
  body: string;
}

export interface AnalysisVisualizations {
  analysisId: string;
  ratingProgression: AnalysisReportV1['ratingProgression'];
  topicSolveRates: Array<{ tag: string; attemptedProblems: number; solvedProblems: number; solveRate: number | null }>;
  difficultySolveRates: Array<{ label: string; attemptedProblems: number; solvedProblems: number; solveRate: number | null }>;
}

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
      nextCursor: next ? encodeCursor({ id: next.id, createdAt: next.createdAt }) : null,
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

export function parseStoredReport(content: unknown): AnalysisReportV1 {
  const parsed = analysisReportV1Schema.safeParse(content);
  if (!parsed.success) throw new AnalysisError('STORED_REPORT_INVALID');
  return parsed.data;
}

export function buildAnalysisExport(
  analysisId: string,
  format: 'markdown' | 'csv',
  report: AnalysisReportV1,
): AnalysisExportResult {
  if (format === 'markdown') {
    return {
      contentType: 'text/markdown; charset=utf-8',
      filename: `analysis-${analysisId}.md`,
      body: formatReportMarkdown(report),
    };
  }
  return {
    contentType: 'text/csv; charset=utf-8',
    filename: `analysis-${analysisId}.csv`,
    body: formatReportCsv(report),
  };
}

export function buildAnalysisVisualizations(
  analysisId: string,
  report: AnalysisReportV1,
): AnalysisVisualizations {
  return {
    analysisId,
    ratingProgression: report.ratingProgression,
    topicSolveRates: report.topicStatistics.map((topic) => ({
      tag: topic.tag,
      attemptedProblems: topic.uniqueProblemsAttempted,
      solvedProblems: topic.uniqueProblemsSolved,
      solveRate: topic.solveRate,
    })),
    difficultySolveRates: report.difficultyStatistics.map((bucket) => ({
      label: bucket.label,
      attemptedProblems: bucket.attemptedProblems,
      solvedProblems: bucket.solvedProblems,
      solveRate: bucket.solveRate,
    })),
  };
}

export function toHistoryItem(entry: AnalysisHistoryEntry): AnalysisHistoryItem {
  const { id, codeforcesUsername, status, startedAt, completedAt, createdAt } = entry;
  return { id, codeforcesUsername, status, startedAt, completedAt, createdAt };
}

export function toAnalysisView(analysis: AnalysisRecord, fullContent: AnalysisReportV1 | null): AnalysisView {
  const { errorCode } = analysis;
  return { ...toHistoryItem(analysis), errorCode, fullContent };
}

function decodeCursor(cursor: string): AnalysisCursor {
  try {
    const json = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = cursorSchema.safeParse(JSON.parse(json));
    if (!parsed.success || Buffer.from(json).toString('base64url') !== cursor) {
      throw new Error('Invalid cursor.');
    }
    return parsed.data;
  } catch {
    throw new HttpError(422, 'VALIDATION_ERROR', 'The analysis cursor is invalid.');
  }
}

function encodeCursor(cursor: AnalysisCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}
