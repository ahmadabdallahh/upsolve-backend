import { randomBytes } from 'node:crypto';
import { formatEnvErrors, isProductionRuntime, parseEnv, SECRET_ENV_FIELDS } from '../../config/env';

const productionEnv: Record<string, string> = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/upsolve?sslmode=require',
  SESSION_SECRET: 'a1'.repeat(16),
  TOKEN_HMAC_SECRET: 'b2'.repeat(16),
  FRONTEND_URL: 'https://upsolve.xyz',
  CORS_ORIGINS: 'https://upsolve.xyz',
  SESSION_COOKIE_SAME_SITE: 'none',
  SMTP_HOST: 'smtp.gmail.com',
  SMTP_PORT: '587',
  SMTP_USER: 'sender@gmail.com',
  SMTP_PASS: 'password',
  SMTP_FROM: 'UpSolve <no-reply@upsolve.xyz>',
  GOOGLE_GENAI_API_KEY: 'key',
  GOOGLE_GENAI_MODEL: 'gemini',
  GOOGLE_OAUTH_CLIENT_ID: 'client',
  GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
  GOOGLE_OAUTH_REDIRECT_URL: 'https://upsolve.xyz/api/v1/auth/google/callback',
  BYOK_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
  REDIS_URL: 'rediss://redis.example.com:6379',
  CRON_SECRET: 'cron-secret-at-least-32-characters-long',
};

function issuePaths(input: Record<string, string | undefined>): string[] {
  const result = parseEnv(input);
  return result.success ? [] : result.error.issues.map((issue) => String(issue.path[0]));
}

describe('environment parsing', () => {
  it('accepts production-style .env values under Jest test mode', () => {
    const result = parseEnv({
      ...productionEnv,
      NODE_ENV: 'test',
      REDIS_URL: '',
      CORS_ORIGINS: 'https://upsolve.xyz,http://localhost:3001',
      ALLOW_LOCALHOST_ORIGINS: '',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.NODE_ENV).toBe('test');
      expect(result.data.SESSION_COOKIE_SAME_SITE).toBe('none');
    }
  });

  it('keeps production validation strict for SameSite=None, Redis, and localhost origins', () => {
    expect(parseEnv({ ...productionEnv, SESSION_COOKIE_SAME_SITE: 'none' }).success).toBe(true);
    expect(issuePaths({ ...productionEnv, REDIS_URL: '' })).toContain('REDIS_URL');
    expect(issuePaths({ ...productionEnv, REDIS_URL: '', ALLOW_IN_MEMORY_RATE_LIMIT: 'true' }))
      .not.toContain('REDIS_URL');
    expect(issuePaths({
      ...productionEnv,
      CORS_ORIGINS: 'https://upsolve.xyz,http://localhost:3001',
    })).toContain('CORS_ORIGINS');
    expect(issuePaths({
      ...productionEnv,
      CORS_ORIGINS: 'https://upsolve.xyz,http://localhost:3001',
      ALLOW_LOCALHOST_ORIGINS: 'true',
    })).not.toContain('CORS_ORIGINS');
    expect(issuePaths({ ...productionEnv, NODE_ENV: 'development', SESSION_COOKIE_SAME_SITE: 'none' }))
      .toContain('SESSION_COOKIE_SAME_SITE');
  });

  it('rejects placeholder secrets in production', () => {
    for (const field of SECRET_ENV_FIELDS) {
      expect(issuePaths({ ...productionEnv, [field]: 'replace-with-secret' })).toContain(field);
      expect(issuePaths({ ...productionEnv, [field]: 'change-me-example' })).toContain(field);
    }
    expect(issuePaths({ ...productionEnv, BYOK_ENCRYPTION_KEY_PREVIOUS: 'replace-with-secret' }))
      .toContain('BYOK_ENCRYPTION_KEY_PREVIOUS');
    expect(issuePaths({ ...productionEnv, METRICS_TOKEN: 'replace-with-metrics-token' }))
      .toContain('METRICS_TOKEN');
    expect(issuePaths({ ...productionEnv, BYOK_ENCRYPTION_KEYS: 'example-key-map' }))
      .toContain('BYOK_ENCRYPTION_KEYS');
    expect(parseEnv({
      ...productionEnv,
      NODE_ENV: 'development',
      SESSION_COOKIE_SAME_SITE: 'lax',
      SESSION_SECRET: 'replace-with-secret-0123456789abcdef',
    }).success).toBe(true);
  });

  it('accepts freshly generated random secrets in production', () => {
    const random = () => randomBytes(32).toString('base64');
    const result = parseEnv({
      ...productionEnv,
      SESSION_SECRET: random(),
      TOKEN_HMAC_SECRET: random(),
      SMTP_PASS: random(),
      GOOGLE_GENAI_API_KEY: random(),
      GOOGLE_OAUTH_CLIENT_SECRET: random(),
      BYOK_ENCRYPTION_KEY: random(),
      CRON_SECRET: random(),
      METRICS_TOKEN: random(),
      BYOK_ENCRYPTION_KEYS: JSON.stringify({ '1': random(), '2': random() }),
    });
    expect(result.success).toBe(true);
  });

  it('includes the failing field and per-field message in boot errors', () => {
    const result = parseEnv({ ...productionEnv, METRICS_TOKEN: 'replace-with-metrics-token' });
    expect(result.success).toBe(false);
    if (result.success) return;
    const message = formatEnvErrors(result.error.issues);
    expect(message).toContain('METRICS_TOKEN: Must not use a placeholder value in production');
    expect(formatEnvErrors([{ path: ['SESSION_SECRET'], message: 'Must differ from TOKEN_HMAC_SECRET' }]))
      .toBe('SESSION_SECRET: Must differ from TOKEN_HMAC_SECRET');
  });

  it('requires 32+ character CRON_SECRET and METRICS_TOKEN when set', () => {
    expect(parseEnv({ ...productionEnv, CRON_SECRET: undefined }).success).toBe(true);
    expect(issuePaths({ ...productionEnv, CRON_SECRET: 'too-short' })).toContain('CRON_SECRET');
    expect(parseEnv({ ...productionEnv, CRON_SECRET: 'c3'.repeat(16) }).success).toBe(true);
    expect(issuePaths({ ...productionEnv, CRON_SECRET: 'c'.repeat(32) })).toContain('CRON_SECRET');
    expect(issuePaths({ ...productionEnv, METRICS_TOKEN: 'short-token' })).toContain('METRICS_TOKEN');
    expect(parseEnv({ ...productionEnv, METRICS_TOKEN: 'm4'.repeat(16) }).success).toBe(true);
    expect(issuePaths({ ...productionEnv, METRICS_TOKEN: 'm'.repeat(32) })).toContain('METRICS_TOKEN');
    expect(issuePaths({ ...productionEnv, SESSION_SECRET: 'a'.repeat(32) })).toContain('SESSION_SECRET');
    expect(issuePaths({ ...productionEnv, TOKEN_HMAC_SECRET: 'b'.repeat(32) })).toContain('TOKEN_HMAC_SECRET');
  });

  it('validates BYOK_ENCRYPTION_KEYS as a JSON version map of base64 32-byte keys', () => {
    const key = (fill: number) => Buffer.alloc(32, fill).toString('base64');
    expect(parseEnv({ ...productionEnv, BYOK_ENCRYPTION_KEYS: JSON.stringify({ '1': key(1), '2': key(2) }) }).success)
      .toBe(true);
    expect(issuePaths({ ...productionEnv, BYOK_ENCRYPTION_KEYS: '{not-json' }))
      .toContain('BYOK_ENCRYPTION_KEYS');
    expect(issuePaths({ ...productionEnv, BYOK_ENCRYPTION_KEYS: JSON.stringify({ '0': key(1) }) }))
      .toContain('BYOK_ENCRYPTION_KEYS');
    expect(issuePaths({ ...productionEnv, BYOK_ENCRYPTION_KEYS: JSON.stringify({ 'one': key(1) }) }))
      .toContain('BYOK_ENCRYPTION_KEYS');
    expect(issuePaths({ ...productionEnv, BYOK_ENCRYPTION_KEYS: JSON.stringify({ '1': 'short' }) }))
      .toContain('BYOK_ENCRYPTION_KEYS');
    expect(issuePaths({ ...productionEnv, BYOK_ENCRYPTION_KEYS: JSON.stringify({ '1': key(1), '-2': key(2) }) }))
      .toContain('BYOK_ENCRYPTION_KEYS');
  });

  it('parses RUN_RUNTIME_MIGRATIONS as a boolean defaulting to true', () => {
    const base = parseEnv({ ...productionEnv });
    expect(base.success).toBe(true);
    if (base.success) expect(base.data.RUN_RUNTIME_MIGRATIONS).toBe(true);
    const disabled = parseEnv({ ...productionEnv, RUN_RUNTIME_MIGRATIONS: 'false' });
    expect(disabled.success).toBe(true);
    if (disabled.success) expect(disabled.data.RUN_RUNTIME_MIGRATIONS).toBe(false);
    expect(parseEnv({ ...productionEnv, RUN_RUNTIME_MIGRATIONS: '1' })).toMatchObject({
      success: true,
      data: { RUN_RUNTIME_MIGRATIONS: true },
    });
    expect(issuePaths({ ...productionEnv, RUN_RUNTIME_MIGRATIONS: 'sometimes' }))
      .toContain('RUN_RUNTIME_MIGRATIONS');
  });

  it('parses RUN_BACKGROUND_MAINTENANCE as a boolean defaulting to true', () => {
    const base = parseEnv({ ...productionEnv });
    expect(base.success).toBe(true);
    if (base.success) expect(base.data.RUN_BACKGROUND_MAINTENANCE).toBe(true);
    const disabled = parseEnv({ ...productionEnv, RUN_BACKGROUND_MAINTENANCE: 'false' });
    expect(disabled.success).toBe(true);
    if (disabled.success) expect(disabled.data.RUN_BACKGROUND_MAINTENANCE).toBe(false);
    expect(parseEnv({ ...productionEnv, RUN_BACKGROUND_MAINTENANCE: '1' })).toMatchObject({
      success: true,
      data: { RUN_BACKGROUND_MAINTENANCE: true },
    });
    expect(issuePaths({ ...productionEnv, RUN_BACKGROUND_MAINTENANCE: 'sometimes' }))
      .toContain('RUN_BACKGROUND_MAINTENANCE');
  });

  it('parses optional mail provider settings and rejects placeholders when set', () => {
    const defaults = parseEnv({ ...productionEnv });
    expect(defaults.success).toBe(true);
    if (defaults.success) {
      expect(defaults.data.AGENTBOXD_API_KEY).toBeUndefined();
      expect(defaults.data.AGENTBOXD_INBOX_ID).toBeUndefined();
      expect(defaults.data.RESEND_API_KEY).toBeUndefined();
      expect(defaults.data.SENDGRID_API_KEY).toBeUndefined();
      expect(defaults.data.MAIL_PROVIDER_ORDER).toBeUndefined();
      expect(defaults.data.MAIL_FROM).toBeUndefined();
      expect(defaults.data.AGENTBOXD_BASE_URL).toBe('https://api.agentboxd.com');
    }
    const configured = parseEnv({
      ...productionEnv,
      AGENTBOXD_API_KEY: 'agentboxd-key',
      AGENTBOXD_INBOX_ID: 'inbox-id',
      AGENTBOXD_BASE_URL: 'https://mail.example.com',
      RESEND_API_KEY: 'resend-key',
      SENDGRID_API_KEY: 'sendgrid-key',
      MAIL_FROM: 'UpSolve <no-reply@upsolve.xyz>',
      MAIL_PROVIDER_ORDER: 'agentboxd,smtp',
    });
    expect(configured.success).toBe(true);
    if (configured.success) {
      expect(configured.data).toMatchObject({
        AGENTBOXD_API_KEY: 'agentboxd-key',
        AGENTBOXD_INBOX_ID: 'inbox-id',
        AGENTBOXD_BASE_URL: 'https://mail.example.com',
        RESEND_API_KEY: 'resend-key',
        SENDGRID_API_KEY: 'sendgrid-key',
        MAIL_FROM: 'UpSolve <no-reply@upsolve.xyz>',
        MAIL_PROVIDER_ORDER: 'agentboxd,smtp',
      });
    }
    const blank = parseEnv({
      ...productionEnv,
      AGENTBOXD_API_KEY: '',
      AGENTBOXD_INBOX_ID: '  ',
      RESEND_API_KEY: '',
      SENDGRID_API_KEY: '',
      AGENTBOXD_BASE_URL: '',
      MAIL_PROVIDER_ORDER: '',
    });
    expect(blank.success).toBe(true);
    if (blank.success) {
      expect(blank.data.AGENTBOXD_API_KEY).toBeUndefined();
      expect(blank.data.AGENTBOXD_INBOX_ID).toBeUndefined();
      expect(blank.data.AGENTBOXD_BASE_URL).toBe('https://api.agentboxd.com');
      expect(blank.data.MAIL_PROVIDER_ORDER).toBeUndefined();
    }
    expect(issuePaths({ ...productionEnv, AGENTBOXD_API_KEY: 'replace-with-key' }))
      .toContain('AGENTBOXD_API_KEY');
    expect(issuePaths({ ...productionEnv, RESEND_API_KEY: 'example-key' }))
      .toContain('RESEND_API_KEY');
    expect(issuePaths({ ...productionEnv, SENDGRID_API_KEY: 'change-me-key' }))
      .toContain('SENDGRID_API_KEY');
    expect(issuePaths({ ...productionEnv, AGENTBOXD_BASE_URL: 'not-a-url' }))
      .toContain('AGENTBOXD_BASE_URL');
  });

  it('requires database TLS and a non-localhost SMTP host in production', () => {
    expect(issuePaths({ ...productionEnv, DATABASE_URL: 'postgresql://u:p@db.example.com/app' }))
      .toContain('DATABASE_URL');
    expect(issuePaths({ ...productionEnv, DATABASE_URL: 'postgresql://u:p@db.example.com/app?sslmode=disable' }))
      .toContain('DATABASE_URL');
    expect(parseEnv({
      ...productionEnv,
      DATABASE_URL: 'postgresql://u:p@db.example.com/app?sslmode=verify-full',
    }).success).toBe(true);
    expect(issuePaths({ ...productionEnv, SMTP_HOST: 'localhost' })).toContain('SMTP_HOST');
    expect(issuePaths({ ...productionEnv, SMTP_HOST: '127.0.0.1' })).toContain('SMTP_HOST');
    expect(parseEnv({ ...productionEnv, CRON_SECRET: '' }).success).toBe(true);
  });

  it('boots production without CRON_SECRET and defaults the per-user AI budget', () => {
    const withoutCron = { ...productionEnv };
    delete withoutCron.CRON_SECRET;
    const result = parseEnv(withoutCron);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.CRON_SECRET).toBeUndefined();
      expect(result.data.GEMINI_PER_USER_DAILY_BUDGET).toBe(50);
    }
    expect(parseEnv({ ...productionEnv, GEMINI_PER_USER_DAILY_BUDGET: '25' }).success).toBe(true);
    expect(issuePaths({ ...productionEnv, GEMINI_PER_USER_DAILY_BUDGET: '0' }))
      .toContain('GEMINI_PER_USER_DAILY_BUDGET');
  });

  it('defaults to production when NODE_ENV is omitted on Vercel', () => {
    const withoutNodeEnv = { ...productionEnv, NODE_ENV: undefined };
    expect(issuePaths({ ...withoutNodeEnv, VERCEL_ENV: 'production', REDIS_URL: '' }))
      .toContain('REDIS_URL');
    const result = parseEnv({ ...withoutNodeEnv, VERCEL_ENV: 'production' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.NODE_ENV).toBe('production');
    expect(issuePaths({ ...withoutNodeEnv, VERCEL: '1', REDIS_URL: '' })).toContain('REDIS_URL');
  });

  it('treats Vercel production as production even when NODE_ENV=development', () => {
    expect(isProductionRuntime({ NODE_ENV: 'development', VERCEL_ENV: 'production' })).toBe(true);
    expect(isProductionRuntime({ NODE_ENV: 'development', VERCEL: '1' })).toBe(true);
    expect(isProductionRuntime({ NODE_ENV: 'development' })).toBe(false);
    expect(isProductionRuntime({ NODE_ENV: 'test', VERCEL: '1' })).toBe(false);

    const prodWithDev = parseEnv({
      ...productionEnv,
      NODE_ENV: 'development',
      VERCEL_ENV: 'production',
    });
    expect(prodWithDev.success).toBe(true);
    if (prodWithDev.success) expect(prodWithDev.data.NODE_ENV).toBe('production');
    expect(issuePaths({
      ...productionEnv,
      NODE_ENV: 'development',
      VERCEL_ENV: 'production',
      REDIS_URL: '',
    })).toContain('REDIS_URL');
    expect(issuePaths({
      ...productionEnv,
      NODE_ENV: 'development',
      VERCEL_ENV: 'production',
      SESSION_SECRET: 'replace-with-secret-0123456789abcdef',
    })).toContain('SESSION_SECRET');
    expect(issuePaths({
      ...productionEnv,
      NODE_ENV: 'development',
      VERCEL: '1',
      DATABASE_URL: 'postgresql://u:p@db.example.com/app',
    })).toContain('DATABASE_URL');
  });
});
