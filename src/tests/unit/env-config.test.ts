import { parseEnv } from '../../config/env';

const productionEnv: Record<string, string> = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/upsolve?sslmode=require',
  SESSION_SECRET: 'a'.repeat(32),
  TOKEN_HMAC_SECRET: 'b'.repeat(32),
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
    const fields = [
      'SESSION_SECRET',
      'TOKEN_HMAC_SECRET',
      'SMTP_PASS',
      'GOOGLE_GENAI_API_KEY',
      'GOOGLE_OAUTH_CLIENT_SECRET',
      'BYOK_ENCRYPTION_KEY',
      'CRON_SECRET',
    ] as const;
    for (const field of fields) {
      expect(issuePaths({ ...productionEnv, [field]: 'replace-with-secret' })).toContain(field);
      expect(issuePaths({ ...productionEnv, [field]: 'change-me-example' })).toContain(field);
    }
    expect(issuePaths({ ...productionEnv, BYOK_ENCRYPTION_KEY_PREVIOUS: 'replace-with-secret' }))
      .toContain('BYOK_ENCRYPTION_KEY_PREVIOUS');
    expect(parseEnv({
      ...productionEnv,
      NODE_ENV: 'development',
      SESSION_COOKIE_SAME_SITE: 'lax',
      SESSION_SECRET: 'replace-with-secret-0123456789abcdef',
    }).success).toBe(true);
  });

  it('requires database TLS, a non-localhost SMTP host, and CRON_SECRET in production', () => {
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
    expect(issuePaths({ ...productionEnv, CRON_SECRET: '' })).toContain('CRON_SECRET');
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
});
