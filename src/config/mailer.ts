import nodemailer from 'nodemailer';
import { env } from './env';
import { logger } from '../utils/logger';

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

export const mailer = nodemailer.createTransport({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  secure: env.SMTP_PORT === 465,
  auth: {
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
  },
  ...MAIL_TIMEOUTS,
});

export const mailFrom = resolvedFrom.from;
