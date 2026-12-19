import type {
  AnalysisExportFormat,
  AnalysisExportResult,
  AnalysisHistoryItem,
  AnalysisListOptions,
  AnalysisView,
  AnalysisVisualizations,
} from '../analysis/analysis-report-access';
import type { BasicUserProfile } from '../users/profile.types';

export interface CoachStudentProfile extends BasicUserProfile {}

export interface StudentCursor {
  createdAt: string;
  studentId: string;
}

export type StudentUsernameCursor = StudentCursor;

export interface AnalysisHistoryReader {
  list(userId: string, options: AnalysisListOptions): Promise<{
    analyses: AnalysisHistoryItem[];
    nextCursor: string | null;
  }>;
  get(userId: string, analysisId: string): Promise<AnalysisView>;
  status(userId: string, analysisId: string): Promise<AnalysisHistoryItem & { errorCode: string | null }>;
  visualizations(userId: string, analysisId: string): Promise<AnalysisVisualizations>;
  export(
    userId: string,
    analysisId: string,
    format: AnalysisExportFormat,
  ): Promise<AnalysisExportResult>;
}

export interface CoachRepository {
  listEligibleStudents(
    coachId: string,
    limit: number,
    cursor?: StudentUsernameCursor,
  ): Promise<{ students: CoachStudentProfile[]; hasMore: boolean }>;
  findEligibleStudent(coachId: string, studentId: string): Promise<CoachStudentProfile | null>;
}
