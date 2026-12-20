import type { AuditContext, AuthAuditRecorder } from '../audit/audit.types';
import type { PasswordHasher } from '../auth/auth.types';
import { NotFoundError } from '../../utils/application-error';
import { assertAccountReauth } from './account.helpers';
import type { ReauthProof } from './account.types';
import { csvCell } from '../../utils/csv';
import type { AnalysisRecord } from '../analysis/analysis.types';
import type { TrainingPlan, TrainingPlanItem } from '../training/training.types';
import type { UserAccount } from '../auth/auth.types';
import type { PreferencesService } from './preferences.service';
import type { UserPreferences } from './preferences.types';
import type { UserExportRepository } from './export.repository';
import type { UserRepository } from './users.types';

export const EXPORT_PAGE_SIZE = 100;

export interface UserExportData {
  exportedAt: string;
  profile: UserAccount;
  preferences: UserPreferences;
  analyses: AnalysisRecord[];
  training: { plans: TrainingPlan[] };
}

export type ExportChunkWriter = (chunk: string) => Promise<void> | void;

export interface ExportSecurity {
  findAccount(userId: string): Promise<{ passwordHash: string | null } | null>;
  passwords: PasswordHasher;
  audit?: AuthAuditRecorder;
}

export class ExportService {
  private readonly now: () => Date;

  constructor(
    private readonly users: Pick<UserRepository, 'findById'>,
    private readonly preferences: PreferencesService,
    private readonly analyses: UserExportRepository,
    now: () => Date = () => new Date(),
    private readonly security?: ExportSecurity,
  ) {
    this.now = now;
  }

  async authorize(userId: string, proof: ReauthProof): Promise<void> {
    if (!this.security) return;
    const account = await this.security.findAccount(userId);
    if (!account) throw new NotFoundError();
    await assertAccountReauth(
      this.security.passwords,
      account.passwordHash,
      proof,
      'Sign in with Google again before exporting your account.',
    );
  }

  async recordExport(userId: string, context?: AuditContext): Promise<void> {
    await this.security?.audit?.record(userId, 'data_exported', context);
  }

  jsonFilename(): string {
    return `upsolve-export-${dateStamp(this.now())}.json`;
  }

  async json(userId: string): Promise<{ data: UserExportData; filename: string }> {
    const data = await this.build(userId);
    return { data, filename: this.jsonFilename() };
  }

  async streamJson(userId: string, write: ExportChunkWriter): Promise<void> {
    const profile = await this.users.findById(userId);
    if (!profile) throw new NotFoundError();
    const preferences = await this.preferences.get(userId);
    const exportedAt = this.now().toISOString();
    const fetchPage = this.analyses.listAnalysesPage
      ? (cursor?: { createdAt: string; id: string }) =>
        this.analyses.listAnalysesPage!(userId, EXPORT_PAGE_SIZE, cursor)
      : undefined;
    // Fetch the first page before writing headers so initial DB failures can still return a clean error status.
    let page = fetchPage ? await fetchPage(undefined) : await this.analyses.listAnalyses(userId);
    const trainingPlans = await this.listTrainingPlans(userId);

    await write(
      `{"exportedAt":${JSON.stringify(exportedAt)},`
      + `"profile":${JSON.stringify(profile)},`
      + `"preferences":${JSON.stringify(preferences)},`
      + '"analyses":[',
    );

    let first = true;
    for (;;) {
      for (const analysis of page) {
        await write(`${first ? '' : ','}${JSON.stringify(analysis)}`);
        first = false;
      }
      if (!fetchPage || page.length < EXPORT_PAGE_SIZE) break;
      const last = page[page.length - 1]!;
      page = await fetchPage({ createdAt: last.createdAt, id: last.id });
      if (page.length === 0) break;
    }
    await write(`],"training":${JSON.stringify({ plans: trainingPlans })}}`);
  }

  async csv(userId: string): Promise<{ data: string; filename: string }> {
    const profile = await this.users.findById(userId);
    if (!profile) throw new NotFoundError();
    const analyses = this.analyses.listAnalysisSummaries
      ? await this.analyses.listAnalysisSummaries(userId)
      : await this.analyses.listAnalyses(userId);
    const trainingPlans = await this.listTrainingPlans(userId);
    return {
      data: toCsv(profile, analyses, trainingPlans),
      filename: `upsolve-export-${dateStamp(this.now())}.csv`,
    };
  }

  private async build(userId: string): Promise<UserExportData> {
    const profile = await this.users.findById(userId);
    if (!profile) throw new NotFoundError();
    const [preferences, analyses, trainingPlans] = await Promise.all([
      this.preferences.get(userId),
      this.analyses.listAnalyses(userId),
      this.listTrainingPlans(userId),
    ]);
    return {
      exportedAt: this.now().toISOString(),
      profile,
      preferences,
      analyses,
      training: { plans: trainingPlans },
    };
  }

  private listTrainingPlans(userId: string): Promise<TrainingPlan[]> {
    return this.analyses.listTrainingPlans
      ? this.analyses.listTrainingPlans(userId)
      : Promise.resolve([]);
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
  'training_plan_id',
  'training_week_start',
  'training_plan_status',
  'training_plan_summary',
  'training_item_id',
  'training_problem_identity',
  'training_item_title',
  'training_item_rating',
  'training_item_origin',
  'training_item_status',
  'training_item_reason',
];
const TRAINING_EMPTY_CELLS = ['', '', '', '', '', '', '', '', '', '', ''];

function toCsv(
  profile: UserAccount,
  analyses: AnalysisRecord[],
  trainingPlans: TrainingPlan[] = [],
): string {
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
    ...TRAINING_EMPTY_CELLS,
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
      ...TRAINING_EMPTY_CELLS,
    ].map(csvCell).join(','));
  }
  for (const plan of trainingPlans) {
    lines.push(trainingPlanRow(profile, plan).map(csvCell).join(','));
    for (const item of plan.items) {
      lines.push(trainingItemRow(profile, plan, item).map(csvCell).join(','));
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

type CsvCellValue = string | number | boolean | null;

function trainingPlanRow(profile: UserAccount, plan: TrainingPlan): CsvCellValue[] {
  return [
    'training_plan',
    profile.username,
    profile.email,
    profile.role,
    '',
    '',
    '',
    '',
    '',
    plan.status,
    '',
    '',
    '',
    plan.createdAt,
    plan.id,
    plan.weekStart,
    plan.status,
    plan.summary,
    '',
    '',
    '',
    '',
    '',
    '',
    '',
  ];
}

function trainingItemRow(
  profile: UserAccount,
  plan: TrainingPlan,
  item: TrainingPlanItem,
): CsvCellValue[] {
  return [
    'training_item',
    profile.username,
    profile.email,
    profile.role,
    '',
    '',
    '',
    '',
    '',
    item.status,
    '',
    '',
    item.completedAt ?? '',
    item.createdAt,
    plan.id,
    plan.weekStart,
    plan.status,
    plan.summary,
    item.id,
    item.problemIdentity,
    item.title,
    item.rating === null ? '' : String(item.rating),
    item.origin,
    item.status,
    item.reason,
  ];
}
function dateStamp(value: Date): string {
  return value.toISOString().slice(0, 10);
}
