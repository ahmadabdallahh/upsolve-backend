import {
  accountLockedMessage,
  analysisCompletedMessage,
  analysisFailedMessage,
  emailChangeVerificationMessage,
  emailChangedMessage,
  passwordResetMessage,
  verificationMessage,
  twoFactorCodeMessage,
} from './mail.messages';
import type { MailDelivery, MailMessage } from './mail.types';

export abstract class MessageMailDelivery implements MailDelivery {
  constructor(protected readonly frontendUrl: string) {}

  sendVerification(email: string, code: string): Promise<void> {
    return this.deliver(verificationMessage(email, code));
  }

  sendPasswordReset(email: string, token: string): Promise<void> {
    return this.deliver(passwordResetMessage(email, token, this.frontendUrl));
  }

  sendEmailChangeVerification(email: string, code: string): Promise<void> {
    return this.deliver(emailChangeVerificationMessage(email, code));
  }

  sendEmailChanged(oldEmail: string, newEmail: string): Promise<void> {
    return this.deliver(emailChangedMessage(oldEmail, newEmail));
  }

  sendTwoFactorCode(email: string, code: string): Promise<void> {
    return this.deliver(twoFactorCodeMessage(email, code));
  }

  sendAnalysisCompleted(email: string, analysisId: string): Promise<void> {
    return this.deliver(analysisCompletedMessage(email, analysisId, this.frontendUrl));
  }

  sendAnalysisFailed(email: string, analysisId: string, errorCode: string): Promise<void> {
    return this.deliver(analysisFailedMessage(email, analysisId, errorCode, this.frontendUrl));
  }

  sendAccountLocked(email: string): Promise<void> {
    return this.deliver(accountLockedMessage(email));
  }

  protected abstract deliver(message: MailMessage): Promise<void>;
}
