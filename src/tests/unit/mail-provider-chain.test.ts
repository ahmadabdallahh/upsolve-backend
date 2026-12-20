import {
  createMailProviderChain,
  parseMailProviderOrder,
  type MailFetch,
  type MailProviderChainConfig,
} from '../../modules/mail/mail-provider-chain';

type FetchMock = jest.Mock<ReturnType<MailFetch>, Parameters<MailFetch>>;

function response(status: number) {
  return { ok: status >= 200 && status < 300, status };
}

function config(overrides: Partial<MailProviderChainConfig> = {}): MailProviderChainConfig {
  return {
    providerOrder: 'agentboxd,resend,sendgrid,smtp',
    agentboxdApiKey: 'agentboxd-secret',
    agentboxdInboxId: 'inbox-123',
    resendApiKey: 'resend-secret',
    sendgridApiKey: 'sendgrid-secret',
    mailFrom: 'UpSolve <no-reply@upsolve.xyz>',
    ...overrides,
  };
}

const message = {
  from: 'UpSolve <no-reply@upsolve.xyz>',
  to: 'coder@example.com',
  subject: 'Verify',
  text: 'Code 123456',
};

describe('mail provider chain', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('filters unknown provider names from MAIL_PROVIDER_ORDER while preserving valid order', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(parseMailProviderOrder('sendgrid, bogus, smtp, sendgrid')).toEqual({
      order: ['sendgrid', 'smtp'],
      unknown: ['bogus'],
    });
    expect(parseMailProviderOrder(undefined).order).toEqual(['agentboxd', 'resend', 'sendgrid', 'smtp']);
  });

  it('falls back immediately from agentboxd to resend and records status', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(response(500))
      .mockResolvedValueOnce(response(200)) as FetchMock;
    const smtp = { sendMail: jest.fn().mockResolvedValue(undefined) };
    const now = () => new Date('2026-02-01T00:00:00.000Z');
    const chain = createMailProviderChain({ config: config(), smtp, fetchImpl, now });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await chain.sendMail(message);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://api.agentboxd.com/v1/inboxes/inbox-123/messages/send');
    expect(fetchImpl.mock.calls[0]?.[1].headers).toMatchObject({
      Authorization: 'Bearer agentboxd-secret',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(fetchImpl.mock.calls[0]?.[1].body as string)).toEqual({
      to: message.to,
      subject: message.subject,
      text: message.text,
    });
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://api.resend.com/emails');
    expect(JSON.parse(fetchImpl.mock.calls[1]?.[1].body as string)).toEqual({
      from: 'UpSolve <no-reply@upsolve.xyz>',
      to: message.to,
      subject: message.subject,
      text: message.text,
    });
    expect(smtp.sendMail).not.toHaveBeenCalled();

    const status = chain.getStatus();
    expect(status).toMatchObject({
      active: 'agentboxd',
      order: ['agentboxd', 'resend', 'sendgrid', 'smtp'],
      lastErrorProvider: 'agentboxd',
      lastSuccessAt: now().toISOString(),
      lastErrorAt: now().toISOString(),
    });
    expect(status.providers.find((provider) => provider.name === 'agentboxd')).toMatchObject({
      configured: true,
      lastSuccessAt: null,
      lastErrorAt: now().toISOString(),
    });
    expect(status.providers.find((provider) => provider.name === 'resend')).toMatchObject({
      configured: true,
      lastSuccessAt: now().toISOString(),
      lastErrorAt: null,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('mail.provider_failed'));
    const logs = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logs).toContain('agentboxd:MailProviderHttpError');
    expect(logs).not.toContain('agentboxd-secret');
  });

  it('skips agentboxd for header-bearing mail when another provider exists', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(200)) as FetchMock;
    const smtp = { sendMail: jest.fn().mockResolvedValue(undefined) };
    const chain = createMailProviderChain({
      config: config({ providerOrder: 'agentboxd,resend,smtp' }),
      smtp,
      fetchImpl,
    });
    const headers = { 'List-Unsubscribe': '<https://upsolve.xyz/unsubscribe>' };

    await chain.sendMail({ ...message, headers });

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://api.resend.com/emails');
    expect(JSON.parse(fetchImpl.mock.calls[0]?.[1].body as string)).toMatchObject({ headers });
    expect(smtp.sendMail).not.toHaveBeenCalled();
  });

  it('still sends via agentboxd without headers when it is the only configured provider', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(202)) as FetchMock;
    const chain = createMailProviderChain({
      config: config({ providerOrder: 'agentboxd', resendApiKey: undefined, sendgridApiKey: undefined }),
      smtpConfigured: false,
      fetchImpl,
    });

    await chain.sendMail({
      ...message,
      headers: { 'List-Unsubscribe': '<https://upsolve.xyz/unsubscribe>' },
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchImpl.mock.calls[0]?.[1].body as string)).not.toHaveProperty('headers');
  });

  it('supports sendgrid payloads including headers', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response(202)) as FetchMock;
    const chain = createMailProviderChain({
      config: config({ providerOrder: 'sendgrid', agentboxdApiKey: undefined, resendApiKey: undefined }),
      smtpConfigured: false,
      fetchImpl,
    });
    const headers = { 'List-Unsubscribe': '<https://upsolve.xyz/unsubscribe>' };

    await chain.sendMail({ ...message, headers });

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(fetchImpl.mock.calls[0]?.[1].headers).toMatchObject({
      Authorization: 'Bearer sendgrid-secret',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(fetchImpl.mock.calls[0]?.[1].body as string)).toEqual({
      personalizations: [{ to: [{ email: message.to }] }],
      from: { email: 'no-reply@upsolve.xyz', name: 'UpSolve' },
      subject: message.subject,
      content: [{ type: 'text/plain', value: message.text }],
      headers,
    });
  });

  it('times out a hanging HTTP provider and falls back', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchImpl = jest.fn()
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValueOnce(response(200)) as FetchMock;
    const chain = createMailProviderChain({
      config: config({ providerOrder: 'agentboxd,resend', sendgridApiKey: undefined }),
      smtpConfigured: false,
      fetchImpl,
      timeoutMs: 5,
    });

    await chain.sendMail(message);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(chain.getStatus().lastErrorProvider).toBe('agentboxd');
    expect(chain.getStatus().lastSuccessAt).not.toBeNull();
  });

  it('throws an AggregateError when every provider fails and tracks last failure', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(response(500))
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(response(429)) as FetchMock;
    const smtp = { sendMail: jest.fn().mockRejectedValue(new Error('smtp down')) };
    const chain = createMailProviderChain({
      config: config(),
      smtp,
      fetchImpl,
      now: () => new Date('2026-02-01T00:00:00.000Z'),
    });

    const error = await chain.sendMail(message).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toHaveLength(4);
    expect((error as AggregateError).message).toContain('agentboxd, resend, sendgrid, smtp');
    expect(chain.getStatus()).toMatchObject({
      lastErrorProvider: 'smtp',
      lastSuccessAt: null,
      lastErrorAt: '2026-02-01T00:00:00.000Z',
    });
  });

  it('removes unconfigured providers and rejects when none are configured', async () => {
    const chain = createMailProviderChain({
      config: {
        providerOrder: 'agentboxd,resend,sendgrid,smtp',
        mailFrom: 'no-reply@upsolve.xyz',
      },
      smtpConfigured: false,
      fetchImpl: jest.fn() as unknown as FetchMock,
    });

    expect(chain.getStatus()).toMatchObject({ active: null, order: [], configured: [] });
    await expect(chain.sendMail(message)).rejects.toThrow('No mail provider configured');
  });
});
