import type { MailDelivery, MailTransport } from './mail.types';

const VERIFICATION_LIFETIME_MINUTES = 15;
const RESET_LIFETIME_MINUTES = 30;

export class MailService implements MailDelivery {
  constructor(
    private readonly transport: MailTransport,
    private readonly from: string,
  ) {}

  async sendVerification(email: string, code: string): Promise<void> {
    await this.transport.sendMail({
      from: this.from,
      to: email,
      subject: 'Verify your Codeforces AI Analyzer account',
      text: `Your email verification code is ${code}. It expires in ${VERIFICATION_LIFETIME_MINUTES} minutes.`,
    });
  }

  async sendPasswordReset(email: string, token: string): Promise<void> {
    await this.transport.sendMail({
      from: this.from,
      to: email,
      subject: 'Reset your Codeforces AI Analyzer password',
      text: `Use this one-time reset token in the password reset form: ${token}. It expires in ${RESET_LIFETIME_MINUTES} minutes.`,
    });
  }
}
