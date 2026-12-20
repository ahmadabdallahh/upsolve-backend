import 'dotenv/config';
import { z } from 'zod';

function safeOrigin(value: string): URL | null {
    try {
        const url = new URL(value);
        return url.origin === value && ['http:', 'https:'].includes(url.protocol) ? url : null;
    } catch {
        return null;
    }
}

function isLocalhostOrigin(origin: string): boolean {
    const url = safeOrigin(origin);
    if (!url) return false;
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
}

const originSchema = z.string().url().refine(
    (value) => safeOrigin(value) !== null,
    'Must be an HTTP(S) origin without a path',
);

const originListSchema = z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const origins = value.split(',').map((origin) => origin.trim()).filter(Boolean);
    return origins.length > 0 ? origins : undefined;
}, z.array(originSchema).optional());

const googleRedirectSchema = z.string().url().refine((value) => {
    try {
        const url = new URL(value);
        return url.pathname === '/api/v1/auth/google/callback' && !url.search && !url.hash;
    } catch {
        return false;
    }
}, 'Must be the Google OAuth callback URL');

const booleanFlagSchema = z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const normalized = value.trim().toLowerCase();
    if (normalized === '') return undefined;
    if (['true', '1', 'yes'].includes(normalized)) return true;
    if (['false', '0', 'no'].includes(normalized)) return false;
    return value;
}, z.boolean().default(false));

const variedCharacters = (value: string): boolean => new Set(value).size > 1;
const strongSecretSchema = z.string().trim()
    .min(32, 'Must be at least 32 characters long')
    .refine(variedCharacters, 'Must not repeat a single character');

const requiredStrongSecretSchema = strongSecretSchema;

const optionalStrongSecretSchema = z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    strongSecretSchema.optional(),
);

const optionalBooleanTrueByDefaultSchema = z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const normalized = value.trim().toLowerCase();
    if (normalized === '') return undefined;
    if (['true', '1', 'yes'].includes(normalized)) return true;
    if (['false', '0', 'no'].includes(normalized)) return false;
    return value;
}, z.boolean().default(true));

const byokEncryptionKeysSchema = z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(1).superRefine((value, context) => {
        let parsed: unknown;
        try {
            parsed = JSON.parse(value);
        } catch {
            context.addIssue({
                code: 'custom',
                message: 'Must be a JSON object mapping positive key versions to base64 32-byte keys',
            });
            return;
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            context.addIssue({
                code: 'custom',
                message: 'Must be a JSON object mapping positive key versions to base64 32-byte keys',
            });
            return;
        }
        const entries = Object.entries(parsed);
        if (entries.length === 0) {
            context.addIssue({ code: 'custom', message: 'Must contain at least one key version' });
            return;
        }
        for (const [version, key] of entries) {
            if (!/^[1-9]\d*$/.test(version)) {
                context.addIssue({
                    code: 'custom',
                    message: `Key version "${version}" must be a positive integer`,
                });
            }
            if (typeof key !== 'string' || Buffer.from(key, 'base64').length !== 32) {
                context.addIssue({
                    code: 'custom',
                    message: `Key for version "${version}" must be a base64-encoded 32-byte key`,
                });
            }
        }
    }).optional(),
);

const optionalBase64KeySchema = z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().refine(
        (value) => Buffer.from(value, 'base64').length === 32,
        'Must be a base64-encoded 32-byte key',
    ).optional(),
);

const optionalPositiveIntSchema = z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce.number().int().min(1).optional(),
);

const optionalTrimmedStringSchema = z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(1).optional(),
);

export function isProductionRuntime(input: Record<string, string | undefined> = process.env): boolean {
    const nodeEnv = input.NODE_ENV?.trim().toLowerCase();
    if (nodeEnv === 'production') return true;
    // Why: test runners set VERCEL=1 as a listener guard while NODE_ENV=test.
    if (nodeEnv === 'test') return false;
    if (input.VERCEL_ENV?.trim().toLowerCase() === 'production') return true;
    return input.VERCEL?.trim() === '1';
}

export const PLACEHOLDER_SECRET_PATTERN = /replace-with|example|change-me/i;

export function isPlaceholderSecret(value: string | undefined): boolean {
    return typeof value === 'string' && PLACEHOLDER_SECRET_PATTERN.test(value);
}

export function isLocalSmtpHost(host: string): boolean {
    const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
    return normalized === 'localhost'
        || normalized.endsWith('.localhost')
        || normalized === '127.0.0.1'
        || normalized === '::1'
        || normalized === '0.0.0.0';
}

export function hasDatabaseTlsRequirement(value: string): boolean {
    try {
        const url = new URL(value);
        const sslmode = url.searchParams.get('sslmode')?.trim().toLowerCase();
        if (sslmode && ['require', 'verify-ca', 'verify-full'].includes(sslmode)) return true;
        const ssl = url.searchParams.get('ssl')?.trim().toLowerCase();
        return ssl === 'true' || ssl === '1';
    } catch {
        return false;
    }
}

export const SECRET_ENV_FIELDS = [
    'SESSION_SECRET',
    'TOKEN_HMAC_SECRET',
    'SMTP_PASS',
    'GOOGLE_GENAI_API_KEY',
    'GOOGLE_OAUTH_CLIENT_SECRET',
    'BYOK_ENCRYPTION_KEY',
    'BYOK_ENCRYPTION_KEY_PREVIOUS',
    'BYOK_ENCRYPTION_KEYS',
    'CRON_SECRET',
    'METRICS_TOKEN',
    'AGENTBOXD_API_KEY',
    'RESEND_API_KEY',
    'SENDGRID_API_KEY',
] as const;

function defaultNodeEnv(input: Record<string, string | undefined>): 'development' | 'test' | 'production' {
    const nodeEnv = input.NODE_ENV?.trim();
    if (nodeEnv === 'production' || nodeEnv === 'test' || nodeEnv === 'development') return nodeEnv;
    return isProductionRuntime(input) ? 'production' : 'development';
}

const baseEnvSchema = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().min(1).max(65_535).default(8000),
    DATABASE_URL: z.string().url().refine(
        (value) => {
            try {
                return ['postgres:', 'postgresql:'].includes(new URL(value).protocol);
            } catch {
                return false;
            }
        },
        'Must be a PostgreSQL connection URL',
    ),
    SESSION_SECRET: requiredStrongSecretSchema,
    TOKEN_HMAC_SECRET: requiredStrongSecretSchema,
    BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
    FRONTEND_URL: originSchema,
    CORS_ORIGINS: originListSchema,
    ALLOW_LOCALHOST_ORIGINS: booleanFlagSchema,
    SESSION_COOKIE_SAME_SITE: z.enum(['lax', 'none']).default('lax'),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: z.coerce.number().int().min(1).max(65_535),
    SMTP_USER: z.string().min(1),
    SMTP_PASS: z.string().min(1),
    SMTP_FROM: z.string().min(1),
    MAIL_FROM: optionalTrimmedStringSchema,
    MAIL_PROVIDER_ORDER: optionalTrimmedStringSchema,
    AGENTBOXD_API_KEY: optionalTrimmedStringSchema,
    AGENTBOXD_INBOX_ID: optionalTrimmedStringSchema,
    AGENTBOXD_BASE_URL: z.preprocess(
        (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
        z.string().url().default('https://api.agentboxd.com'),
    ),
    RESEND_API_KEY: optionalTrimmedStringSchema,
    SENDGRID_API_KEY: optionalTrimmedStringSchema,
    GOOGLE_GENAI_API_KEY: z.string().min(1),
    GOOGLE_GENAI_MODEL: z.string().min(1),
    GOOGLE_OAUTH_CLIENT_ID: z.string().min(1),
    GOOGLE_OAUTH_CLIENT_SECRET: z.string().min(1),
    GOOGLE_OAUTH_REDIRECT_URL: googleRedirectSchema,
    INITIAL_ADMIN_EMAIL: z.preprocess(
        (value) => {
            if (typeof value !== 'string') return value;
            const email = value.trim().toLowerCase();
            return email === '' ? undefined : email;
        },
        z.string().email().max(254).optional(),
    ),
    GEMINI_DAILY_REQUEST_BUDGET: z.coerce.number().int().positive().default(1_000),
    GEMINI_PER_USER_DAILY_BUDGET: z.coerce.number().int().positive().default(50),
    BYOK_ENCRYPTION_KEY: z.string().refine(
        (value) => Buffer.from(value, 'base64').length === 32,
        'Must be a base64-encoded 32-byte key',
    ),
    BYOK_ENCRYPTION_KEY_PREVIOUS: optionalBase64KeySchema,
    BYOK_ENCRYPTION_KEY_VERSION: optionalPositiveIntSchema,
    BYOK_ENCRYPTION_KEYS: byokEncryptionKeysSchema,
    CRON_SECRET: optionalStrongSecretSchema,
    RUN_RUNTIME_MIGRATIONS: optionalBooleanTrueByDefaultSchema,
    RUN_BACKGROUND_MAINTENANCE: optionalBooleanTrueByDefaultSchema,
    UPLOAD_DIR: z.string().trim().min(1).default('uploads'),
    REDIS_URL: z.preprocess(
        (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
        z.string().url().refine(
            (value) => {
                try {
                    return ['redis:', 'rediss:'].includes(new URL(value).protocol);
                } catch {
                    return false;
                }
            },
            'Must be a Redis connection URL',
        ).optional(),
    ),
    ALLOW_IN_MEMORY_RATE_LIMIT: booleanFlagSchema,
    METRICS_TOKEN: optionalStrongSecretSchema,
});

function createEnvSchema(nodeEnv: 'development' | 'test' | 'production', production: boolean) {
    return baseEnvSchema.extend({
        NODE_ENV: z.preprocess(
            (value) => {
                const normalized = typeof value === 'string' && value.trim() === '' ? undefined : value;
                // Why: Vercel production overrides NODE_ENV=development; normalize the
                // effective runtime mode so downstream env consumers stay production.
                if (production && normalized === 'development') return 'production';
                return normalized;
            },
            z.enum(['development', 'test', 'production']).default(nodeEnv),
        ),
    }).superRefine((config, context) => {
        if (config.SESSION_SECRET === config.TOKEN_HMAC_SECRET) {
            context.addIssue({
                code: 'custom',
                path: ['TOKEN_HMAC_SECRET'],
                message: 'Must differ from SESSION_SECRET',
            });
        }

        // Test runs load production-style .env values while Jest sets NODE_ENV=test.
        if (config.SESSION_COOKIE_SAME_SITE === 'none' && config.NODE_ENV === 'development' && !production) {
            context.addIssue({
                code: 'custom',
                path: ['SESSION_COOKIE_SAME_SITE'],
                message: 'SameSite=None requires production HTTPS',
            });
        }

        if (!production) return;

        for (const field of SECRET_ENV_FIELDS) {
            const value = config[field];
            if (isPlaceholderSecret(value)) {
                context.addIssue({
                    code: 'custom',
                    path: [field],
                    message: 'Must not use a placeholder value in production',
                });
            }
        }

        if (!hasDatabaseTlsRequirement(config.DATABASE_URL)) {
            context.addIssue({
                code: 'custom',
                path: ['DATABASE_URL'],
                message: 'Production DATABASE_URL must require TLS (sslmode=require|verify-ca|verify-full or ssl=true)',
            });
        }

        if (isLocalSmtpHost(config.SMTP_HOST)) {
            context.addIssue({
                code: 'custom',
                path: ['SMTP_HOST'],
                message: 'Production SMTP_HOST must not be localhost',
            });
        }

        if (config.SMTP_PORT === 25) {
            context.addIssue({
                code: 'custom',
                path: ['SMTP_PORT'],
                message: 'Production SMTP_PORT must use TLS (465 or 587 with STARTTLS)',
            });
        }

        if (!config.REDIS_URL && !config.ALLOW_IN_MEMORY_RATE_LIMIT) {
            context.addIssue({
                code: 'custom',
                path: ['REDIS_URL'],
                message: 'Required in production for shared rate limiting (or set ALLOW_IN_MEMORY_RATE_LIMIT=true)',
            });
        }

        const frontendUrl = safeOrigin(config.FRONTEND_URL);
        const localhostAllowed = config.ALLOW_LOCALHOST_ORIGINS;
        const frontendIsAllowedLocal = localhostAllowed && isLocalhostOrigin(config.FRONTEND_URL);
        if (frontendUrl?.protocol !== 'https:' && !frontendIsAllowedLocal) {
            context.addIssue({
                code: 'custom',
                path: ['FRONTEND_URL'],
                message: 'Production frontend origin must use HTTPS',
            });
        } else if (!localhostAllowed && isLocalhostOrigin(config.FRONTEND_URL)) {
            context.addIssue({
                code: 'custom',
                path: ['FRONTEND_URL'],
                message: 'Production frontend origin cannot be localhost unless ALLOW_LOCALHOST_ORIGINS=true',
            });
        }

        const invalidCorsOrigin = (config.CORS_ORIGINS ?? []).some((origin) => {
            const url = safeOrigin(origin);
            if (!url) return true;
            if (localhostAllowed && isLocalhostOrigin(origin)) return false;
            return url.protocol !== 'https:' || isLocalhostOrigin(origin);
        });
        if (invalidCorsOrigin) {
            context.addIssue({
                code: 'custom',
                path: ['CORS_ORIGINS'],
                message: 'Production CORS origins must use HTTPS and exclude localhost unless ALLOW_LOCALHOST_ORIGINS=true',
            });
        }

        const redirect = new URL(config.GOOGLE_OAUTH_REDIRECT_URL);
        if (redirect.protocol !== 'https:') {
            context.addIssue({
                code: 'custom',
                path: ['GOOGLE_OAUTH_REDIRECT_URL'],
                message: 'Production OAuth callback must use HTTPS',
            });
        }
    });
}

export function parseEnv(input: Record<string, string | undefined> = process.env) {
    const production = isProductionRuntime(input)
        || input.NODE_ENV?.trim().toLowerCase() === 'production';
    return createEnvSchema(defaultNodeEnv(input), production).safeParse(input);
}

export function formatEnvErrors(
    issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }>,
): string {
    return issues
        .map((issue) => `${String(issue.path[0] ?? 'environment')}: ${issue.message}`)
        .join('; ');
}

const parsed = parseEnv(process.env);

if (!parsed.success) {
    throw new Error(`Invalid environment configuration: ${formatEnvErrors(parsed.error.issues)}`);
}

export const env = parsed.data;
export type Environment = typeof env;
