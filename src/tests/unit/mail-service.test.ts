import { MailService } from '../../modules/mail/mail.service';
import type { MailTransport } from '../../modules/mail/mail.types';
import {
  MAIL_TIMEOUTS,
  createMailTransportOptions,
  mailProviderStatus,
  mailer,
  resolveMailFrom,
  shouldRequireStartTls,
} from '../../config/mailer';

describe('MailService', () => {
  it('sends verification codes in plain text without echoing them in a URL', async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined);
    const service = new MailService(
      { sendMail } satisfies MailTransport,
      'Upsolve <noreply@example.com>',
      'https://upsolve.xyz',
    );

    await service.sendVerification('coder@example.com', '004201');

    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      from: 'Upsolve <noreply@example.com>',
      to: 'coder@example.com',
      text: expect.stringContaining('004201'),
    }));
    expect(sendMail.mock.calls[0]![0]).not.toHaveProperty('html');
  });

  it('sends reset tokens only to the requested mailbox', async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined);
    const service = new MailService(
      { sendMail } satisfies MailTransport,
      'noreply@example.com',
      'https://upsolve.xyz',
    );
    const token = 'A'.repeat(43);

    await service.sendPasswordReset('coder+tag@example.com', token);

    const message = sendMail.mock.calls[0]![0] as { subject: string; text: string };
    expect(message).toMatchObject({ to: 'coder+tag@example.com' });
    expect(message.subject).toBe('Reset your Upsolve password');
    expect(message.text).toContain(token);
    expect(message.text).toContain(
      `https://upsolve.xyz/reset-password?email=${encodeURIComponent('coder+tag@example.com')}&token=${encodeURIComponent(token)}`,
    );
  });

  it('uses the Upsolve brand and frontend links for analysis emails', async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined);
    const service = new MailService(
      { sendMail } satisfies MailTransport,
      'noreply@example.com',
      'https://upsolve.xyz/',
    );
    const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

    await service.sendAnalysisCompleted('coder@example.com', analysisId);
    await service.sendAnalysisFailed('coder@example.com', analysisId, 'ANALYSIS_FAILED');
    await service.sendVerification('coder@example.com', '004201');

    const completed = sendMail.mock.calls[0]![0] as { subject: string; text: string };
    expect(completed.text).toContain(`https://upsolve.xyz/reports/${analysisId}`);
    expect(completed.text).not.toContain('/api/v1/analyses/');
    const failed = sendMail.mock.calls[1]![0] as { text: string };
    expect(failed.text).toContain('https://upsolve.xyz/dashboard');
    const verification = sendMail.mock.calls[2]![0] as { subject: string };
    expect(verification.subject).toBe('Verify your Upsolve account');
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

describe('default mailer provider chain', () => {
  it('exposes the configured provider chain through the shared mailer transport', () => {
    expect(typeof mailer.sendMail).toBe('function');
    const status = mailProviderStatus();
    expect(status.providers.map((provider) => provider.name)).toEqual([
      'agentboxd',
      'resend',
      'sendgrid',
      'smtp',
    ]);
    expect(status.configured).toContain('smtp');
    expect(status.active).toBe(status.order[0]);
  });
});
