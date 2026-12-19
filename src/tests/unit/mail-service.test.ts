import { MailService } from '../../modules/mail/mail.service';
import type { MailTransport } from '../../modules/mail/mail.types';
import { MAIL_TIMEOUTS, createMailTransportOptions, resolveMailFrom, shouldRequireStartTls } from '../../config/mailer';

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

describe('mail sender resolution and SMTP timeouts', () => {
  it('uses configured sender for non-Gmail or matching Gmail accounts', () => {
    expect(resolveMailFrom({
      smtpHost: 'smtp.sendgrid.net',
      smtpUser: 'apikey',
      smtpFrom: 'UpSolve <no-reply@upsolve.xyz>',
    })).toEqual({ from: 'UpSolve <no-reply@upsolve.xyz>', overridden: false });

    expect(resolveMailFrom({
      smtpHost: 'smtp.gmail.com',
      smtpUser: 'platform@example.com',
      smtpFrom: 'UpSolve <platform@example.com>',
    })).toEqual({ from: 'UpSolve <platform@example.com>', overridden: false });
  });

  it('uses the Gmail account address when configured From differs', () => {
    const resolved = resolveMailFrom({
      smtpHost: 'smtp.gmail.com',
      smtpUser: 'platform.vercode@gmail.com',
      smtpFrom: 'UpSolve AI Analyzer <no-reply@upsolve.verification>',
    });
    expect(resolved.from).toBe('platform.vercode@gmail.com');
    expect(resolved.overridden).toBe(true);
    expect(resolved.configuredFromDomain).toBe('upsolve.verification');
    expect(resolved.smtpUserDomain).toBe('gmail.com');
  });

  it('sets bounded SMTP connection, greeting, and socket timeouts', () => {
    expect(MAIL_TIMEOUTS.connectionTimeout).toBeGreaterThan(0);
    expect(MAIL_TIMEOUTS.greetingTimeout).toBeGreaterThan(0);
    expect(MAIL_TIMEOUTS.socketTimeout).toBeGreaterThan(MAIL_TIMEOUTS.connectionTimeout);
  });

  it('requires STARTTLS for non-localhost SMTP hosts', () => {
    expect(shouldRequireStartTls('smtp.gmail.com', 587)).toBe(true);
    expect(shouldRequireStartTls('smtp.gmail.com', 465)).toBe(false);
    expect(shouldRequireStartTls('localhost', 587)).toBe(false);
    expect(shouldRequireStartTls('127.0.0.1', 587)).toBe(false);
    expect(createMailTransportOptions({
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: 587,
      SMTP_USER: 'u',
      SMTP_PASS: 'p',
    })).toMatchObject({ secure: false, requireTLS: true });
  });
});
