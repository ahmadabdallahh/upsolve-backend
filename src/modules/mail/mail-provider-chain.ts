import { logger } from '../../utils/logger';
import type { MailMessage, MailTransport } from './mail.types';

export const MAIL_PROVIDERS = ['agentboxd', 'resend', 'sendgrid', 'smtp'] as const;
export type MailProviderName = (typeof MAIL_PROVIDERS)[number];

export const DEFAULT_MAIL_PROVIDER_ORDER: readonly MailProviderName[] = MAIL_PROVIDERS;
export const MAIL_PROVIDER_HTTP_TIMEOUT_MS = 8_000;
export const AGENTBOXD_DEFAULT_BASE_URL = 'https://api.agentboxd.com';

export interface MailProviderEntryStatus {
  name: MailProviderName;
  configured: boolean;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
}

export interface MailProviderStatus {
  active: MailProviderName | null;
  order: MailProviderName[];
  configured: MailProviderName[];
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastErrorProvider: MailProviderName | null;
  providers: MailProviderEntryStatus[];
}

export interface MailProviderChainConfig {
  providerOrder?: string;
  agentboxdApiKey?: string;
  agentboxdInboxId?: string;
  agentboxdBaseUrl?: string;
  resendApiKey?: string;
  sendgridApiKey?: string;
  mailFrom: string;
}

export interface MailFetchResponse {
  ok: boolean;
  status: number;
  body?: { cancel?: () => Promise<void> } | null;
}

export type MailFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<MailFetchResponse>;

export interface MailProviderChainOptions {
  config: MailProviderChainConfig;
  /** Nodemailer-backed transport used by the `smtp` provider. */
  smtp?: MailTransport;
  smtpConfigured?: boolean;
  fetchImpl?: MailFetch;
  timeoutMs?: number;
  now?: () => Date;
}

export function parseMailProviderOrder(raw: string | undefined): {
  order: MailProviderName[];
  unknown: string[];
} {
  if (!raw || raw.trim() === '') return { order: [...DEFAULT_MAIL_PROVIDER_ORDER], unknown: [] };
  const seen = new Set<MailProviderName>();
  const order: MailProviderName[] = [];
  const unknown: string[] = [];
  for (const part of raw.split(',')) {
    const name = part.trim().toLowerCase();
    if (!name) continue;
    if (!(MAIL_PROVIDERS as readonly string[]).includes(name)) {
      unknown.push(name);
      continue;
    }
    const provider = name as MailProviderName;
    if (!seen.has(provider)) {
      seen.add(provider);
      order.push(provider);
    }
  }
  return {
    order: order.length > 0 ? order : [...DEFAULT_MAIL_PROVIDER_ORDER],
    unknown,
  };
}

interface ProviderRuntime {
  name: MailProviderName;
  configured: boolean;
  send(message: MailMessage & { from: string }): Promise<void>;
}

class MailProviderHttpError extends Error {
  constructor(readonly status: number) {
    super(`Mail provider returned HTTP ${status}`);
    this.name = 'MailProviderHttpError';
  }
}

class MailProviderTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Mail provider timed out after ${timeoutMs}ms`);
    this.name = 'MailProviderTimeoutError';
  }
}

async function postJson(
  fetchImpl: MailFetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs: number,
): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new MailProviderTimeoutError(timeoutMs));
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([
      fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: controller.signal,
      }),
      timeout,
    ]);
    try {
      void response.body?.cancel?.().catch(() => undefined);
    } catch {
      // Best-effort body cleanup; some mock responses have no cancelable body.
    }
    if (!response.ok) throw new MailProviderHttpError(response.status);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function parseFromAddress(from: string): { email: string; name?: string } {
  const bracketed = from.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (bracketed?.[2]) {
    const name = bracketed[1]?.trim();
    return { email: bracketed[2].trim(), ...(name ? { name } : {}) };
  }
  return { email: from.trim() };
}

function errorLogFields(error: unknown): { errorName: string; statusCode?: number } {
  if (error instanceof MailProviderHttpError) {
    return { errorName: error.name, statusCode: error.status };
  }
  if (error instanceof Error) return { errorName: error.name };
  return { errorName: 'UnknownError' };
}

export class MailProviderChain implements MailTransport {
  private readonly order: MailProviderName[];
  private readonly providers: ProviderRuntime[];
  private readonly mailFrom: string;
  private readonly timeoutMs: number;
  private readonly now: () => Date;
  private lastSuccessAt: string | null = null;
  private lastErrorAt: string | null = null;
  private lastErrorProvider: MailProviderName | null = null;
  private readonly providerStats = new Map<MailProviderName, { lastSuccessAt: string | null; lastErrorAt: string | null }>();

  constructor(options: MailProviderChainOptions) {
    const config = options.config;
    const fetchImpl = options.fetchImpl ?? (fetch as unknown as MailFetch);
    const timeoutMs = options.timeoutMs ?? MAIL_PROVIDER_HTTP_TIMEOUT_MS;
    const baseUrl = (config.agentboxdBaseUrl?.trim() || AGENTBOXD_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.mailFrom = config.mailFrom;
    this.timeoutMs = timeoutMs;
    this.now = options.now ?? (() => new Date());

    const agentboxdApiKey = config.agentboxdApiKey?.trim();
    const agentboxdInboxId = config.agentboxdInboxId?.trim();
    const resendApiKey = config.resendApiKey?.trim();
    const sendgridApiKey = config.sendgridApiKey?.trim();
    const smtpConfigured = options.smtpConfigured ?? Boolean(options.smtp);
    const smtp = options.smtp;

    this.providers = [
      {
        name: 'agentboxd',
        configured: Boolean(agentboxdApiKey && agentboxdInboxId),
        send: (message) => postJson(
          fetchImpl,
          `${baseUrl}/v1/inboxes/${encodeURIComponent(agentboxdInboxId!)}/messages/send`,
          { Authorization: `Bearer ${agentboxdApiKey}` },
          { to: message.to, subject: message.subject, text: message.text },
          timeoutMs,
        ),
      },
      {
        name: 'resend',
        configured: Boolean(resendApiKey),
        send: (message) => postJson(
          fetchImpl,
          'https://api.resend.com/emails',
          { Authorization: `Bearer ${resendApiKey}` },
          {
            from: this.mailFrom,
            to: message.to,
            subject: message.subject,
            text: message.text,
            ...(message.headers ? { headers: message.headers } : {}),
          },
          timeoutMs,
        ),
      },
      {
        name: 'sendgrid',
        configured: Boolean(sendgridApiKey),
        send: (message) => postJson(
          fetchImpl,
          'https://api.sendgrid.com/v3/mail/send',
          { Authorization: `Bearer ${sendgridApiKey}` },
          {
            personalizations: [{ to: [{ email: message.to }] }],
            from: parseFromAddress(this.mailFrom),
            subject: message.subject,
            content: [{ type: 'text/plain', value: message.text }],
            ...(message.headers ? { headers: message.headers } : {}),
          },
          timeoutMs,
        ),
      },
      {
        name: 'smtp',
        configured: smtpConfigured,
        send: async (message) => {
          if (!smtp) throw new Error('SMTP transport is not configured');
          await smtp.sendMail(message);
        },
      },
    ];

    const parsed = parseMailProviderOrder(config.providerOrder);
    if (parsed.unknown.length > 0) {
      logger.warn('mail.unknown_providers_ignored', { errorMessage: parsed.unknown.join(',') });
    }
    const configuredNames = new Set(this.providers.filter((provider) => provider.configured).map((provider) => provider.name));
    this.order = parsed.order.filter((name) => configuredNames.has(name));
    for (const provider of this.providers) {
      this.providerStats.set(provider.name, { lastSuccessAt: null, lastErrorAt: null });
    }
  }

  async sendMail(message: MailMessage & { from: string }): Promise<void> {
    if (this.order.length === 0) {
      throw new Error('No mail provider configured');
    }
    const errors: Error[] = [];
    const hasHeaders = Boolean(message.headers && Object.keys(message.headers).length > 0);
    for (const name of this.order) {
      // Agentboxd API does not support custom headers; prefer another configured
      // provider so digest unsubscribe headers are preserved.
      if (name === 'agentboxd' && hasHeaders && this.order.length > 1) continue;
      const provider = this.providers.find((candidate) => candidate.name === name)!;
      try {
        await provider.send(message);
        const timestamp = this.now().toISOString();
        this.lastSuccessAt = timestamp;
        const stats = this.providerStats.get(name)!;
        stats.lastSuccessAt = timestamp;
        return;
      } catch (error) {
        const timestamp = this.now().toISOString();
        this.lastErrorAt = timestamp;
        this.lastErrorProvider = name;
        this.providerStats.get(name)!.lastErrorAt = timestamp;
        const fields = errorLogFields(error);
        logger.warn('mail.provider_failed', {
          errorName: `${name}:${fields.errorName}`,
          ...(fields.statusCode ? { statusCode: fields.statusCode } : {}),
        });
        const wrapped = new Error(`Mail provider ${name} failed: ${fields.errorName}`, { cause: error });
        wrapped.name = 'MailProviderError';
        errors.push(wrapped);
      }
    }
    if (errors.length === 0) {
      throw new Error('No mail provider available for this message');
    }
    throw new AggregateError(errors, `All mail providers failed (${this.order.join(', ')})`);
  }

  getStatus(): MailProviderStatus {
    return {
      active: this.order[0] ?? null,
      order: [...this.order],
      configured: this.providers.filter((provider) => provider.configured).map((provider) => provider.name),
      lastSuccessAt: this.lastSuccessAt,
      lastErrorAt: this.lastErrorAt,
      lastErrorProvider: this.lastErrorProvider,
      providers: this.providers.map((provider) => ({
        name: provider.name,
        configured: provider.configured,
        lastSuccessAt: this.providerStats.get(provider.name)?.lastSuccessAt ?? null,
        lastErrorAt: this.providerStats.get(provider.name)?.lastErrorAt ?? null,
      })),
    };
  }
}

export function createMailProviderChain(options: MailProviderChainOptions): MailProviderChain {
  return new MailProviderChain(options);
}

let defaultChain: MailProviderChain | null = null;

export function setDefaultMailProviderChain(chain: MailProviderChain): void {
  defaultChain = chain;
}

export function mailProviderStatus(): MailProviderStatus {
  if (defaultChain) return defaultChain.getStatus();
  return {
    active: null,
    order: [],
    configured: [],
    lastSuccessAt: null,
    lastErrorAt: null,
    lastErrorProvider: null,
    providers: MAIL_PROVIDERS.map((name) => ({
      name,
      configured: false,
      lastSuccessAt: null,
      lastErrorAt: null,
    })),
  };
}
