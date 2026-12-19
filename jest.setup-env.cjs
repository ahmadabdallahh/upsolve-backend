// Loads an optional local .env, then fills every required variable with a
// dummy value so tests run in a clean clone without any environment file.
// Existing environment values (CI, shell, or local .env) win.
require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || '.env' });

const defaults = {
    NODE_ENV: 'test',
    PORT: '8000',
    DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/upsolve_test',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789',
    TOKEN_HMAC_SECRET: 'test-token-hmac-secret-0123456789abcdef0123456789',
    BCRYPT_ROUNDS: '10',
    FRONTEND_URL: 'http://localhost:3001',
    CORS_ORIGINS: '',
    ALLOW_LOCALHOST_ORIGINS: 'true',
    SESSION_COOKIE_SAME_SITE: 'lax',
    TRUST_PROXY_HOPS: '0',
    SMTP_HOST: 'smtp.test.invalid',
    SMTP_PORT: '587',
    SMTP_USER: 'test-user',
    SMTP_PASS: 'test-pass',
    SMTP_FROM: 'UpSolve <no-reply@test.invalid>',
    GOOGLE_GENAI_API_KEY: 'test-genai-key',
    GOOGLE_GENAI_MODEL: 'gemini-test-model',
    GOOGLE_OAUTH_CLIENT_ID: 'test-oauth-client-id',
    GOOGLE_OAUTH_CLIENT_SECRET: 'test-oauth-client-secret',
    GOOGLE_OAUTH_REDIRECT_URL: 'http://localhost:8000/api/v1/auth/google/callback',
    BYOK_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    UPLOAD_DIR: 'uploads',
};

for (const [key, value] of Object.entries(defaults)) {
    if (process.env[key] === undefined || process.env[key] === '') {
        process.env[key] = value;
    }
}
// Empty (not deleted) so env.ts dotenv re-loads cannot repopulate a local REDIS_URL;
// unit/integration tests stay on in-memory rate limiters.
process.env.REDIS_URL = '';
process.env.NODE_ENV = 'test';
