import { AnalysisError } from '../../utils/application-error';
import { formatReportCsv, formatReportMarkdown } from './analysis-export';
import { formatReportPdf } from './analysis-pdf';
import { analysisReportV1Schema } from './engine/schemas/analysis-report.schema';
import type { AnalysisReportV1 } from './engine/schemas/analysis-report.schema';
import type { AnalysisHistoryEntry, AnalysisRecord, AnalysisStatus } from './analysis.types';

export interface AnalysisListOptions {
  limit: number;
  cursor?: string;
  status?: AnalysisStatus;
  handle?: string;
}

export type AnalysisHistoryItem = Pick<
  AnalysisHistoryEntry,
  'id' | 'codeforcesUsername' | 'selection' | 'status' | 'startedAt' | 'completedAt' | 'createdAt'
>;
export type AnalysisView = AnalysisHistoryItem & {
  errorCode: string | null;
  fullContent: AnalysisReportV1 | null;
};

export type AnalysisExportFormat = 'markdown' | 'csv' | 'pdf';

export interface AnalysisExportResult {
  contentType: string;
  filename: string;
  body: string | Buffer;
}

export interface AnalysisVisualizations {
  analysisId: string;
  ratingProgression: AnalysisReportV1['ratingProgression'];
  topicSolveRates: Array<{ tag: string; attemptedProblems: number; solvedProblems: number; solveRate: number | null }>;
  difficultySolveRates: Array<{ label: string; attemptedProblems: number; solvedProblems: number; solveRate: number | null }>;
}

export function parseStoredReport(content: unknown): AnalysisReportV1 {
  const parsed = analysisReportV1Schema.safeParse(content);
  if (!parsed.success) throw new AnalysisError('STORED_REPORT_INVALID');
  return parsed.data;
}

export function buildAnalysisExport(
  analysisId: string,
  format: AnalysisExportFormat,
  report: AnalysisReportV1,
): AnalysisExportResult {
  if (format === 'markdown') {
    return {
      contentType: 'text/markdown; charset=utf-8',
      filename: `analysis-${analysisId}.md`,
      body: formatReportMarkdown(report),
    };
  }
  if (format === 'pdf') {
    return {
      contentType: 'application/pdf',
      filename: `analysis-${analysisId}.pdf`,
      body: formatReportPdf(report),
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
  const { id, codeforcesUsername, selection, status, startedAt, completedAt, createdAt } = entry;
  return { id, codeforcesUsername, selection, status, startedAt, completedAt, createdAt };
}

export function toAnalysisView(analysis: AnalysisRecord, fullContent: AnalysisReportV1 | null): AnalysisView {
  const { errorCode } = analysis;
  return { ...toHistoryItem(analysis), errorCode, fullContent };
}
