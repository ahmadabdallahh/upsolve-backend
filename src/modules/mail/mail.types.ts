export interface MailDelivery {
  sendVerification(email: string, code: string): Promise<void>;
  sendPasswordReset(email: string, token: string): Promise<void>;
  sendEmailChangeVerification?(email: string, code: string): Promise<void>;
  sendEmailChanged?(oldEmail: string, newEmail: string): Promise<void>;
  sendAnalysisCompleted?(email: string, analysisId: string): Promise<void>;
  sendAnalysisFailed?(email: string, analysisId: string, errorCode: string): Promise<void>;
}

export interface MailTransport {
  sendMail(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
  }): Promise<unknown>;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}
