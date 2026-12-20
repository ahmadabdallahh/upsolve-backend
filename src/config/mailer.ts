import nodemailer from 'nodemailer';
import { env, isLocalSmtpHost, type Environment } from './env';
import { logger } from '../utils/logger';
import {
  createMailProviderChain,
  mailProviderStatus,
  parseMailProviderOrder,
  setDefaultMailProviderChain,
} from '../modules/mail/mail-provider-chain';

export { mailProviderStatus, parseMailProviderOrder };

export const MAIL_TIMEOUTS = {
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 20_000,
} as const;

export interface MailFromResolution {
  from: string;
  overridden: boolean;
  configuredFromDomain?: string;
  smtpUserDomain?: string;
}

function extractAddress(value: string): string | null {
  const bracket = value.match(/<([^>]+)>/)?.[1]?.trim();
  const candidate = bracket ?? value.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : null;
}

/**
 * Gmail SMTP rewrites From to the authenticated account unless the configured
 * address is a verified alias. Use the authenticated Gmail account address.
 */
export function resolveMailFrom(input: {
  smtpHost: string;
  smtpUser: string;
  smtpFrom: string;
}): MailFromResolution {
  const configured = extractAddress(input.smtpFrom);
  const authenticated = extractAddress(input.smtpUser);
  const isGmailHost = /(^|\.)(gmail|googlemail)\.com$/i.test(input.smtpHost.trim());
  const isGmailUser = authenticated?.toLowerCase().endsWith('@gmail.com') ?? false;
  if (
    (!isGmailHost && !isGmailUser)
    || !configured
    || !authenticated
    || configured.toLowerCase() === authenticated.toLowerCase()
  ) {
    return { from: input.smtpFrom, overridden: false };
  }
  return {
    from: authenticated,
    overridden: true,
    configuredFromDomain: configured.split('@')[1],
    smtpUserDomain: authenticated.split('@')[1],
  };
}

const resolvedFrom = resolveMailFrom({
  smtpHost: env.SMTP_HOST,
  smtpUser: env.SMTP_USER,
  smtpFrom: env.SMTP_FROM,
});

if (resolvedFrom.overridden) {
  logger.warn('mail.from_overridden', {
    configuredFromDomain: resolvedFrom.configuredFromDomain,
    smtpUserDomain: resolvedFrom.smtpUserDomain,
  });
}

export function shouldRequireStartTls(host: string, port: number): boolean {
  return port !== 465 && !isLocalSmtpHost(host);
}

export function createMailTransportOptions(
  config: Pick<Environment, 'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_USER' | 'SMTP_PASS'> = env,
) {
  return {
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_PORT === 465,
    requireTLS: shouldRequireStartTls(config.SMTP_HOST, config.SMTP_PORT),
    auth: {
      user: config.SMTP_USER,
      pass: config.SMTP_PASS,
    },
    ...MAIL_TIMEOUTS,
  };
}

export const smtpTransport = nodemailer.createTransport(createMailTransportOptions());

const providerChain = createMailProviderChain({
  smtp: smtpTransport,
  smtpConfigured: true,
  config: {
    providerOrder: env.MAIL_PROVIDER_ORDER,
    agentboxdApiKey: env.AGENTBOXD_API_KEY,
    agentboxdInboxId: env.AGENTBOXD_INBOX_ID,
    agentboxdBaseUrl: env.AGENTBOXD_BASE_URL,
    resendApiKey: env.RESEND_API_KEY,
    sendgridApiKey: env.SENDGRID_API_KEY,
    mailFrom: env.MAIL_FROM?.trim() || resolvedFrom.from,
  },
});
setDefaultMailProviderChain(providerChain);

export const mailer = providerChain;

export const mailFrom = resolvedFrom.from;
