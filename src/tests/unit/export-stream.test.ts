import type { Pool } from 'pg';
import { NotFoundError } from '../../utils/application-error';
import type { AnalysisRecord } from '../../modules/analysis/analysis.types';
import type { UserAccount } from '../../modules/auth/auth.types';
import { defaultPreferences } from '../../modules/users/preferences.types';
import { ExportController } from '../../modules/users/export.controller';
import { PostgresUserExportRepository, type UserExportRepository } from '../../modules/users/export.repository';
import { EXPORT_PAGE_SIZE, ExportService } from '../../modules/users/export.service';
import type { PreferencesService } from '../../modules/users/preferences.service';
import type { UserRepository } from '../../modules/users/users.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';

const user: UserAccount = {
  id: userId,
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  codeforcesHandle: null,
  isVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-01-03T10:15:00.000Z',
  displayName: 'Coder',
  bio: null,
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
  deactivatedAt: null,
};

function analysis(index: number): AnalysisRecord {
  const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  return {
    id,
    userId,
    codeforcesUsername: 'AmShZ',
    selection: null,
    status: 'completed',
    fullContent: { schemaVersion: '1.0.0', index },
    errorCode: null,
    startedAt: '2026-01-03T10:15:00.000Z',
    completedAt: '2026-01-03T10:16:00.000Z',
    createdAt: new Date(Date.UTC(2026, 0, 3) - index * 1_000).toISOString(),
  };
}

function setupPageRepository(records: AnalysisRecord[]) {
  const pageCalls: Array<{ limit: number; cursor?: { createdAt: string; id: string } }> = [];
  const listAnalysesPage = jest.fn(async (_userId: string, limit: number, cursor?: { createdAt: string; id: string }) => {
    pageCalls.push({ limit, cursor });
    let start = 0;
    if (cursor) {
      start = records.findIndex((entry) => entry.id === cursor.id) + 1;
    }
    return records.slice(start, start + limit);
  });
  const listAnalyses = jest.fn();
  const repository = { listAnalyses, listAnalysesPage } as unknown as UserExportRepository;
  return { repository, listAnalysesPage, listAnalyses, pageCalls };
}

function setupService(repository: UserExportRepository) {
  const users = { findById: jest.fn().mockResolvedValue(user) } as unknown as Pick<UserRepository, 'findById'>;
  const preferences = { get: jest.fn().mockResolvedValue(defaultPreferences()) } as unknown as PreferencesService;
  return new ExportService(users, preferences, repository, () => new Date('2026-01-04T00:00:00.000Z'));
}

describe('streaming JSON account export', () => {
  it('streams keyset pages as valid JSON without loading all analyses', async () => {
    const records = Array.from({ length: EXPORT_PAGE_SIZE * 2 + 37 }, (_, index) => analysis(index));
    const { repository, listAnalysesPage, listAnalyses, pageCalls } = setupPageRepository(records);
    const service = setupService(repository);
    const chunks: string[] = [];

    await service.streamJson(userId, (chunk) => { chunks.push(chunk); });

    expect(listAnalyses).not.toHaveBeenCalled();
    expect(listAnalysesPage).toHaveBeenCalledTimes(3);
    expect(pageCalls.every((call) => call.limit === EXPORT_PAGE_SIZE)).toBe(true);
    expect(chunks.length).toBe(records.length + 2);
    const payload = JSON.parse(chunks.join('')) as {
      exportedAt: string;
      profile: UserAccount;
      preferences: unknown;
      analyses: AnalysisRecord[];
    };
    expect(payload.exportedAt).toBe('2026-01-04T00:00:00.000Z');
    expect(payload.profile.username).toBe('coder_17');
    expect(payload.preferences).toEqual(defaultPreferences());
    expect(payload.analyses).toHaveLength(records.length);
    expect(payload.analyses[0]?.id).toBe(records[0]!.id);
    expect(payload.analyses.at(-1)?.id).toBe(records.at(-1)!.id);
    expect(payload.analyses[0]?.fullContent).toEqual({ schemaVersion: '1.0.0', index: 0 });
    // The last page is short, so no extra empty query is issued.
    expect(pageCalls[2]?.cursor).toEqual({
      createdAt: records[EXPORT_PAGE_SIZE * 2 - 1]!.createdAt,
      id: records[EXPORT_PAGE_SIZE * 2 - 1]!.id,
    });
  });

  it('stops after an exact page multiple with one empty page check', async () => {
    const records = Array.from({ length: EXPORT_PAGE_SIZE }, (_, index) => analysis(index));
    const { repository, listAnalysesPage } = setupPageRepository(records);
    const service = setupService(repository);
    const chunks: string[] = [];

    await service.streamJson(userId, (chunk) => { chunks.push(chunk); });

    expect(listAnalysesPage).toHaveBeenCalledTimes(2);
    expect(JSON.parse(chunks.join('')).analyses).toHaveLength(EXPORT_PAGE_SIZE);
  });

  it('falls back to listAnalyses for repositories without pagination', async () => {
    const records = [analysis(0)];
    const listAnalyses = jest.fn().mockResolvedValue(records);
    const service = setupService({ listAnalyses });
    const chunks: string[] = [];

    await service.streamJson(userId, (chunk) => { chunks.push(chunk); });

    expect(listAnalyses).toHaveBeenCalledWith(userId);
    expect(JSON.parse(chunks.join('')).analyses).toHaveLength(1);
  });

  it('keeps CSV on the summary projection without full_content', async () => {
    const listAnalysisSummaries = jest.fn().mockResolvedValue([
      { ...analysis(0), fullContent: null },
    ]);
    const listAnalyses = jest.fn();
    const service = setupService({ listAnalyses, listAnalysisSummaries });

    const csv = await service.csv(userId);

    expect(listAnalysisSummaries).toHaveBeenCalledWith(userId);
    expect(listAnalyses).not.toHaveBeenCalled();
    expect(csv.data).toContain('AmShZ,completed');
  });

  it('queries Postgres with keyset cursor and bounded limit', async () => {
    const rows = [{
      id: '8a1beb2f-4e45-48bc-8e51-698cf3401f92',
      user_id: userId,
      codeforces_username: 'AmShZ',
      selection: null,
      status: 'completed',
      full_content: null,
      error_code: null,
      started_at: '2026-01-03T10:15:00.000Z',
      completed_at: '2026-01-03T10:16:00.000Z',
      created_at: '2026-01-03T10:15:00.000Z',
    }];
    const query = jest.fn().mockResolvedValue({ rows });
    const repository = new PostgresUserExportRepository({ query } as unknown as Pool);

    await expect(repository.listAnalysesPage(userId, 100)).resolves.toHaveLength(1);
    expect(query.mock.calls[0]?.[0]).toContain('LIMIT $2');
    expect(query.mock.calls[0]?.[1]).toEqual([userId, 100]);

    await repository.listAnalysesPage(userId, 100, {
      createdAt: '2026-01-03T10:15:00.000Z',
      id: '8a1beb2f-4e45-48bc-8e51-698cf3401f92',
    });
    expect(query.mock.calls[1]?.[0]).toContain("date_trunc('milliseconds', created_at AT TIME ZONE 'UTC'), id");
    expect(query.mock.calls[1]?.[0])
      .toContain("date_trunc('milliseconds', $3::timestamptz AT TIME ZONE 'UTC'), $4::uuid");
    expect(query.mock.calls[1]?.[1]).toEqual([
      userId,
      100,
      '2026-01-03T10:15:00.000Z',
      '8a1beb2f-4e45-48bc-8e51-698cf3401f92',
    ]);
  });
});

describe('ExportController streaming behavior', () => {
  function response(overrides: Record<string, unknown> = {}) {
    const res: Record<string, unknown> = {
      locals: { validatedQuery: { format: 'json' } },
      destroyed: false,
      writableEnded: false,
      setHeader: jest.fn(),
      status: jest.fn(() => res),
      write: jest.fn(() => true),
      end: jest.fn(),
      destroy: jest.fn(),
      once: jest.fn(),
      off: jest.fn(),
      ...overrides,
    };
    return res;
  }

  const request = { auth: { userId } };

  it('sets download headers before the first chunk and ends the response', async () => {
    const service = {
      jsonFilename: jest.fn(() => 'upsolve-export-2026-01-04.json'),
      streamJson: jest.fn(async (_userId: string, write: (chunk: string) => Promise<void>) => {
        await write('{"exportedAt":"x","analyses":[');
        await write(']}');
      }),
    } as unknown as ExportService;
    const controller = new ExportController(service);
    const res = response();

    await (controller.download as unknown as (req: unknown, res: unknown) => Promise<void>)(request, res);

    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store, private');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/json; charset=utf-8');
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="upsolve-export-2026-01-04.json"',
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect((res.write as jest.Mock).mock.calls.map(([chunk]) => chunk))
      .toEqual(['{"exportedAt":"x","analyses":[', ']}']);
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(res.destroy).not.toHaveBeenCalled();
  });

  it('propagates errors before headers are written', async () => {
    const service = {
      jsonFilename: jest.fn(() => 'upsolve-export-2026-01-04.json'),
      streamJson: jest.fn().mockRejectedValue(new NotFoundError()),
    } as unknown as ExportService;
    const controller = new ExportController(service);
    const res = response();

    await expect((controller.download as unknown as (req: unknown, res: unknown) => Promise<void>)(request, res))
      .rejects.toBeInstanceOf(NotFoundError);
    expect(res.setHeader).not.toHaveBeenCalledWith('Content-Type', 'application/json; charset=utf-8');
    expect(res.write).not.toHaveBeenCalled();
    expect(res.end).not.toHaveBeenCalled();
  });

  it('destroys the response when a stream fails after headers were sent', async () => {
    const failure = new Error('database disconnected');
    const service = {
      jsonFilename: jest.fn(() => 'upsolve-export-2026-01-04.json'),
      streamJson: jest.fn(async (_userId: string, write: (chunk: string) => Promise<void>) => {
        await write('{"exportedAt":"x","analyses":[');
        throw failure;
      }),
    } as unknown as ExportService;
    const controller = new ExportController(service);
    const res = response();

    await (controller.download as unknown as (req: unknown, res: unknown) => Promise<void>)(request, res);

    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/json; charset=utf-8');
    expect(res.destroy).toHaveBeenCalledWith(failure);
    expect(res.end).not.toHaveBeenCalled();
  });
});
