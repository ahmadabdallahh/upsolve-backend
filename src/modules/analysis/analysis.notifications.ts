import { logger } from '../../utils/logger';
import type { MailDelivery } from '../mail/mail.types';
import type { AnalysisRepository } from './analysis.types';

export class AnalysisNotifier {
  constructor(
    private readonly repository: Pick<AnalysisRepository, 'findOwnerEmail'>,
    private readonly mailer: MailDelivery,
  ) {}

  completed(analysisId: string, userId: string): Promise<void> {
    return this.notify(userId, (email) => this.mailer.sendAnalysisCompleted(email, analysisId));
  }

  failed(analysisId: string, userId: string, code: string): Promise<void> {
    return this.notify(userId, (email) => this.mailer.sendAnalysisFailed(email, analysisId, code));
  }

  private notify(userId: string, send: (email: string) => Promise<void>): Promise<void> {
    return Promise.resolve().then(async () => {
      const email = await this.repository.findOwnerEmail(userId);
      if (email) await send(email);
    }).catch((error: unknown) => {
      logger.error('analysis.notification_failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }
}
