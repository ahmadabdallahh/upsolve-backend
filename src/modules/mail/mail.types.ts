export interface MailDelivery {
  sendVerification(email: string, code: string): Promise<void>;
  sendPasswordReset(email: string, token: string): Promise<void>;
  sendEmailChangeVerification(email: string, code: string): Promise<void>;
  sendEmailChanged(oldEmail: string, newEmail: string): Promise<void>;
  sendTwoFactorCode(email: string, code: string): Promise<void>;
  sendAnalysisCompleted(email: string, analysisId: string): Promise<void>;
  sendAnalysisFailed(email: string, analysisId: string, errorCode: string): Promise<void>;
  sendAccountLocked?(email: string): Promise<void>;
}

export interface MailTransport {
  sendMail(message: MailMessage & { from: string }): Promise<unknown>;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  headers?: Record<string, string>;
}
