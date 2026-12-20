import { env } from '../../config/env';
import { MessageMailDelivery } from './mail.delivery';
import type { MailMessage, MailTransport } from './mail.types';

export class MailService extends MessageMailDelivery {
  constructor(
    private readonly transport: MailTransport,
    private readonly from: string,
    frontendUrl: string = env.FRONTEND_URL,
  ) {
    super(frontendUrl);
  }

  protected async deliver(message: MailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }
}
