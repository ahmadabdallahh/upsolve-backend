import { NotFoundError } from '../../utils/application-error';
import type { AnalysisExportFormat } from '../analysis/analysis-report-access';
import type { AnalysisHistoryReader, CoachRepository, CoachStudentProfile } from './coach.types';
import { decodeStudentCursor, encodeStudentCursor } from './rbac.cursor';

export interface CoachListOptions {
  limit: number;
  cursor?: string;
}

export class CoachService {
  constructor(
    private readonly repository: CoachRepository,
    private readonly history: AnalysisHistoryReader,
  ) {}

  async listStudents(coachId: string, options: CoachListOptions): Promise<{
    students: CoachStudentProfile[];
    nextCursor: string | null;
  }> {
    const cursorFilters = { coachId };
    const cursor = options.cursor
      ? decodeStudentCursor(options.cursor, 'The student cursor is invalid.', cursorFilters)
      : undefined;
    const page = await this.repository.listEligibleStudents(coachId, options.limit, cursor);
    const last = page.students.at(-1);
    return {
      students: page.students,
      nextCursor: page.hasMore && last
        ? encodeStudentCursor({ createdAt: last.createdAt, studentId: last.id }, cursorFilters)
        : null,
    };
  }

  getStudent(coachId: string, studentId: string): Promise<CoachStudentProfile> {
    return this.requireEligibleStudent(coachId, studentId);
  }

  async listStudentAnalyses(
    coachId: string,
    studentId: string,
    options: { limit: number; cursor?: string },
  ) {
    await this.requireEligibleStudent(coachId, studentId);
    return this.history.list(studentId, options);
  }

  async getStudentAnalysis(coachId: string, studentId: string, analysisId: string) {
    await this.requireEligibleStudent(coachId, studentId);
    return this.history.get(studentId, analysisId);
  }

  async getStudentAnalysisStatus(coachId: string, studentId: string, analysisId: string) {
    await this.requireEligibleStudent(coachId, studentId);
    return this.history.status(studentId, analysisId);
  }

  async getStudentAnalysisVisualizations(coachId: string, studentId: string, analysisId: string) {
    await this.requireEligibleStudent(coachId, studentId);
    return this.history.visualizations(studentId, analysisId);
  }

  async exportStudentAnalysis(
    coachId: string,
    studentId: string,
    analysisId: string,
    format: AnalysisExportFormat,
  ) {
    await this.requireEligibleStudent(coachId, studentId);
    return this.history.export(studentId, analysisId, format);
  }

  private async requireEligibleStudent(
    coachId: string,
    studentId: string,
  ): Promise<CoachStudentProfile> {
    const student = await this.repository.findEligibleStudent(coachId, studentId);
    if (!student) throw new NotFoundError();
    return student;
  }
}
