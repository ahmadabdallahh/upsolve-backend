import { NotFoundError } from '../../utils/application-error';
import { csvCell } from '../../utils/csv';
import type { AnalysisRecord } from '../analysis/analysis.types';
import type { UserAccount } from '../auth/auth.types';
import type { PreferencesService } from './preferences.service';
import type { UserPreferences } from './preferences.types';
import type { UserExportRepository } from './export.repository';
import type { UserRepository } from './users.types';

export interface UserExportData {
  exportedAt: string;
  profile: UserAccount;
  preferences: UserPreferences;
  analyses: AnalysisRecord[];
}

export class ExportService {
  private readonly now: () => Date;

  constructor(
    private readonly users: Pick<UserRepository, 'findById'>,
    private readonly preferences: PreferencesService,
    private readonly analyses: UserExportRepository,
    now: () => Date = () => new Date(),
  ) {
    this.now = now;
  }

  async json(userId: string): Promise<{ data: UserExportData; filename: string }> {
    const data = await this.build(userId);
    return { data, filename: `upsolve-export-${dateStamp(this.now())}.json` };
  }

  async csv(userId: string): Promise<{ data: string; filename: string }> {
    const profile = await this.users.findById(userId);
    if (!profile) throw new NotFoundError();
    const analyses = this.analyses.listAnalysisSummaries
      ? await this.analyses.listAnalysisSummaries(userId)
      : await this.analyses.listAnalyses(userId);
    return {
      data: toCsv(profile, analyses),
      filename: `upsolve-export-${dateStamp(this.now())}.csv`,
    };
  }

  private async build(userId: string): Promise<UserExportData> {
    const profile = await this.users.findById(userId);
    if (!profile) throw new NotFoundError();
    const [preferences, analyses] = await Promise.all([
      this.preferences.get(userId),
      this.analyses.listAnalyses(userId),
    ]);
    return { exportedAt: this.now().toISOString(), profile, preferences, analyses };
  }
}

const CSV_COLUMNS = [
  'record_type',
  'username',
  'email',
  'role',
  'display_name',
  'bio',
  'codeforces_handle',
  'analysis_id',
  'analysis_handle',
  'status',
  'error_code',
  'started_at',
  'completed_at',
  'created_at',
];

function toCsv(profile: UserAccount, analyses: AnalysisRecord[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  lines.push([
    'profile',
    profile.username,
    profile.email,
    profile.role,
    profile.displayName ?? '',
    profile.bio ?? '',
    profile.codeforcesHandle ?? '',
    '',
    '',
    '',
    '',
    '',
    '',
    profile.createdAt,
  ].map(csvCell).join(','));
  for (const analysis of analyses) {
    lines.push([
      'analysis',
      profile.username,
      profile.email,
      profile.role,
      '',
      '',
      '',
      analysis.id,
      analysis.codeforcesUsername,
      analysis.status,
      analysis.errorCode ?? '',
      analysis.startedAt ?? '',
      analysis.completedAt ?? '',
      analysis.createdAt,
    ].map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

function dateStamp(value: Date): string {
  return value.toISOString().slice(0, 10);
}
