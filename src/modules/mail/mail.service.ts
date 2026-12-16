import {
  analysisCompletedMessage,
  analysisFailedMessage,
  emailChangeVerificationMessage,
  emailChangedMessage,
  passwordResetMessage,
  verificationMessage,
} from './mail.messages';
import type { MailDelivery, MailTransport } from './mail.types';

export class MailService implements MailDelivery {
  constructor(
    private readonly transport: MailTransport,
    private readonly from: string,
  ) {}

  async sendVerification(email: string, code: string): Promise<void> {
    await this.deliver(verificationMessage(email, code));
  }

  async sendPasswordReset(email: string, token: string): Promise<void> {
    await this.deliver(passwordResetMessage(email, token));
  }

  async sendEmailChangeVerification(email: string, code: string): Promise<void> {
    await this.deliver(emailChangeVerificationMessage(email, code));
  }

  async sendEmailChanged(oldEmail: string, newEmail: string): Promise<void> {
    await this.deliver(emailChangedMessage(oldEmail, newEmail));
  }

  async sendAnalysisCompleted(email: string, analysisId: string): Promise<void> {
    await this.deliver(analysisCompletedMessage(email, analysisId));
  }

  async sendAnalysisFailed(email: string, analysisId: string, errorCode: string): Promise<void> {
    await this.deliver(analysisFailedMessage(email, analysisId, errorCode));
  }

  private async deliver(message: { to: string; subject: string; text: string }): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }
}
