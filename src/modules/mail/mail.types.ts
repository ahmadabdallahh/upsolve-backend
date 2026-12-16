export interface MailDelivery {
  sendVerification(email: string, code: string): Promise<void>;
  sendPasswordReset(email: string, token: string): Promise<void>;
}

export interface MailTransport {
  sendMail(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
  }): Promise<unknown>;
}
