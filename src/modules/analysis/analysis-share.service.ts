import { randomBytes } from 'node:crypto';
import { ConflictError, NotFoundError } from '../../utils/application-error';
import type { AnalysisRepository } from './analysis.types';
import type { AnalysisRecord } from './analysis.types';
import { parseStoredReport, toAnalysisView, type AnalysisView } from './analysis-history.service';

export interface AnalysisShareRecord {
  analysisId: string;
  token: string;
  createdAt: string;
}

export interface AnalysisShareRepository {
  createOrGet(analysisId: string, token: string): Promise<AnalysisShareRecord>;
  revoke(analysisId: string): Promise<void>;
  findByToken(token: string): Promise<AnalysisRecord | null>;
}

export class AnalysisShareService {
  constructor(
    private readonly analyses: Pick<AnalysisRepository, 'findOwned'>,
    private readonly shares: AnalysisShareRepository,
  ) {}

  async create(userId: string, analysisId: string): Promise<{
    analysisId: string;
    token: string;
    path: string;
  }> {
    const analysis = await this.analyses.findOwned(analysisId, userId);
    if (!analysis) throw new NotFoundError();
    if (analysis.status !== 'completed') {
      throw new ConflictError('ANALYSIS_NOT_COMPLETED', 'The analysis is not complete.');
    }
    const share = await this.shares.createOrGet(analysisId, randomBytes(32).toString('base64url'));
    return { analysisId, token: share.token, path: `/api/v1/shared/${share.token}` };
  }

  async revoke(userId: string, analysisId: string): Promise<void> {
    const analysis = await this.analyses.findOwned(analysisId, userId);
    if (!analysis) throw new NotFoundError();
    await this.shares.revoke(analysisId);
  }

  async getPublic(token: string): Promise<AnalysisView> {
    const analysis = await this.shares.findByToken(token);
    if (!analysis) throw new NotFoundError();
    return toAnalysisView(analysis, parseStoredReport(analysis.fullContent));
  }
}
