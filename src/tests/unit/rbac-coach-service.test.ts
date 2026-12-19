import { CoachService } from '../../modules/rbac/coach.service';
import type { AnalysisHistoryReader, CoachRepository, CoachStudentProfile } from '../../modules/rbac/coach.types';

const coachId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const studentId = 'b1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

const student: CoachStudentProfile = {
  id: studentId,
  username: 'coder_17',
  role: 'user',
  codeforcesHandle: 'tourist',
  isVerified: true,
  createdAt: '2026-01-03T10:15:00.000Z',
  displayName: null,
  bio: null,
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
};

function createService() {
  const repository: jest.Mocked<CoachRepository> = {
    listEligibleStudents: jest.fn(),
    findEligibleStudent: jest.fn(),
  };
  const history = {
    list: jest.fn().mockResolvedValue({ analyses: [], nextCursor: null }),
    get: jest.fn().mockResolvedValue({ id: analysisId }),
    status: jest.fn().mockResolvedValue({ id: analysisId }),
    visualizations: jest.fn().mockResolvedValue({ analysisId }),
    export: jest.fn().mockResolvedValue({ body: 'report' }),
  };
  const service = new CoachService(
    repository,
    history as unknown as AnalysisHistoryReader,
  );
  return { service, repository, history };
}

describe('CoachService', () => {
  it('lists eligible students with a stable cursor and hides missing students', async () => {
    const { service, repository } = createService();
    repository.listEligibleStudents.mockResolvedValue({ students: [student], hasMore: true });

    const result = await service.listStudents(coachId, { limit: 1 });
    expect(repository.listEligibleStudents).toHaveBeenCalledWith(coachId, 1, undefined);
    expect(result.students).toEqual([student]);
    const decoded = JSON.parse(Buffer.from(result.nextCursor!, 'base64url').toString('utf8'));
    expect(decoded).toMatchObject({ createdAt: student.createdAt, studentId });
    expect(decoded).toHaveProperty('f', expect.any(String));

    await service.listStudents(coachId, { limit: 1, cursor: result.nextCursor! });
    expect(repository.listEligibleStudents).toHaveBeenLastCalledWith(
      coachId,
      1,
      { createdAt: student.createdAt, studentId },
    );
    await expect(service.listStudents(coachId, {
      limit: 1,
      cursor: result.nextCursor!,
    })).resolves.toMatchObject({ students: [student] });

    repository.findEligibleStudent.mockResolvedValueOnce(null);
    await expect(service.getStudent(coachId, studentId))
      .rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('gates all student analysis endpoints behind eligibility and scopes history to student', async () => {
    const { service, repository, history } = createService();
    repository.findEligibleStudent.mockResolvedValue(null);

    await expect(service.listStudentAnalyses(coachId, studentId, { limit: 20 }))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.getStudentAnalysis(coachId, studentId, analysisId))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.getStudentAnalysisStatus(coachId, studentId, analysisId))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.getStudentAnalysisVisualizations(coachId, studentId, analysisId))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.exportStudentAnalysis(coachId, studentId, analysisId, 'csv'))
      .rejects.toMatchObject({ status: 404 });
    expect(history.list).not.toHaveBeenCalled();
    expect(history.get).not.toHaveBeenCalled();

    repository.findEligibleStudent.mockResolvedValue(student);
    await service.listStudentAnalyses(coachId, studentId, { limit: 20 });
    await service.getStudentAnalysis(coachId, studentId, analysisId);
    await service.getStudentAnalysisStatus(coachId, studentId, analysisId);
    await service.getStudentAnalysisVisualizations(coachId, studentId, analysisId);
    await service.exportStudentAnalysis(coachId, studentId, analysisId, 'csv');
    expect(history.list).toHaveBeenCalledWith(studentId, { limit: 20 });
    expect(history.get).toHaveBeenCalledWith(studentId, analysisId);
    expect(history.status).toHaveBeenCalledWith(studentId, analysisId);
    expect(history.visualizations).toHaveBeenCalledWith(studentId, analysisId);
    expect(history.export).toHaveBeenCalledWith(studentId, analysisId, 'csv');
  });
});
