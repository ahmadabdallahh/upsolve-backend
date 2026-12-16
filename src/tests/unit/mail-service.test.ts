import { MailService } from '../../modules/mail/mail.service';
import type { MailTransport } from '../../modules/mail/mail.types';

describe('MailService', () => {
  it('sends verification codes in plain text without echoing them in a URL', async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined);
    const service = new MailService({ sendMail } satisfies MailTransport, 'Analyzer <noreply@example.com>');

    await service.sendVerification('coder@example.com', '004201');

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      from: 'Analyzer <noreply@example.com>',
      to: 'coder@example.com',
      text: expect.stringContaining('004201'),
    }));
    expect(sendMail.mock.calls[0]![0]).not.toHaveProperty('html');
  });

  it('sends reset tokens only to the requested mailbox', async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined);
    const service = new MailService({ sendMail } satisfies MailTransport, 'noreply@example.com');

    await service.sendPasswordReset('coder@example.com', 'A'.repeat(43));

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'coder@example.com',
      text: expect.stringContaining('A'.repeat(43)),
    }));
  });
});
