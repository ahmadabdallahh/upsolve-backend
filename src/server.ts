import type { Server } from 'node:http';
import { createApp } from './app';
import { env } from './config/env';
import { pool } from './config/database';
import { createSessionMiddleware } from './config/session';
import { mailer, mailFrom } from './config/mailer';
import { AuthService } from './modules/auth/auth.service';
import { createAuthRouter } from './modules/auth/auth.routes';
import { PostgresAuthRepository } from './modules/auth/auth.repository';
import { bcryptPasswordHasher } from './modules/auth/bcrypt-password-hasher';
import { createGoogleOAuthClient } from './modules/auth/google-oauth.client';
import { PostgresGoogleOAuthRepository } from './modules/auth/google-oauth.repository';
import { GoogleOAuthService } from './modules/auth/google-oauth.service';
import { PostgresUserRepository } from './modules/users/users.repository';
import { UsersService } from './modules/users/users.service';
import { createUsersRouter } from './modules/users/users.routes';
import { CodeforcesHttpClient } from './modules/codeforces/codeforces.client';
import { DeterministicAnalysisEngine } from './modules/analysis/engine/analysis-engine';
import { PostgresAnalysisRepository } from './modules/analysis/analysis.repository';
import { AnalysisService } from './modules/analysis/analysis.service';
import { AnalysisPipeline } from './modules/analysis/analysis.pipeline';
import { AnalysisSectionRunner } from './modules/analysis/analysis.section-runner';
import { AnalysisHistoryService } from './modules/analysis/analysis-history.service';
import { createAnalysisRouter } from './modules/analysis/analysis.routes';
import { genai } from './config/genai';
import { GeminiAnalysisInterpreter } from './modules/ai/analysis-interpreter';
import { GeminiJsonGeneratorAdapter } from './modules/ai/gemini-json-generator';
import { MailService } from './modules/mail/mail.service';
import { logger } from './utils/logger';
import { registerServerLifecycle } from './server-lifecycle';

const authService = new AuthService(
  new PostgresAuthRepository(pool),
  new MailService(mailer, mailFrom),
  bcryptPasswordHasher,
  {
    hmacSecret: env.TOKEN_HMAC_SECRET,
    bcryptRounds: env.BCRYPT_ROUNDS,
  },
);
const googleOAuthService = new GoogleOAuthService(
  new PostgresGoogleOAuthRepository(pool),
  createGoogleOAuthClient(
    env.GOOGLE_OAUTH_CLIENT_ID,
    env.GOOGLE_OAUTH_CLIENT_SECRET,
    env.GOOGLE_OAUTH_REDIRECT_URL,
  ),
  { clientId: env.GOOGLE_OAUTH_CLIENT_ID },
);
const usersService = new UsersService(new PostgresUserRepository(pool));
const analysisRepository = new PostgresAnalysisRepository(pool);
const analysisPipeline = new AnalysisPipeline(
  new CodeforcesHttpClient(),
  new DeterministicAnalysisEngine(),
  new AnalysisSectionRunner(new GeminiAnalysisInterpreter(
    new GeminiJsonGeneratorAdapter(genai, env.GOOGLE_GENAI_MODEL),
  )),
);
const analysisService = new AnalysisService(analysisRepository, analysisPipeline);
const analysisHistoryService = new AnalysisHistoryService(analysisRepository);

async function listen(): Promise<Server> {
  const sessionCookie = {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: env.SESSION_COOKIE_SAME_SITE,
    path: '/',
  } as const;
  const app = createApp({
    frontendUrl: env.FRONTEND_URL,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    sessionMiddleware: createSessionMiddleware(pool, env),
    sessionCookie,
    authRouter: createAuthRouter(
      authService,
      {
        cookieSecure: sessionCookie.secure,
        cookieSameSite: sessionCookie.sameSite,
      },
      googleOAuthService,
      env.FRONTEND_URL,
    ),
    usersRouter: createUsersRouter(usersService),
    analysisRouter: createAnalysisRouter(analysisService, analysisHistoryService),
  });

  return new Promise((resolve, reject) => {
    const server = app.listen(env.PORT, () => resolve(server));
    server.once('error', reject);
  });
}

async function startServer(): Promise<void> {
  await pool.query('SELECT 1');
  const staleCount = await analysisRepository.cancelStale();
  if (staleCount > 0) logger.warn('analysis.stale_cancelled', { count: staleCount });
  const server = await listen();
  logger.info('server.started', { port: env.PORT });
  registerServerLifecycle(server);
}

void startServer().catch(async (error: unknown) => {
  const errorName = error instanceof Error ? error.name : 'UnknownError';
  logger.error('server.startup_failed', { errorName });
  await pool.end().catch(() => {
    logger.error('server.database_shutdown_failed');
  });
  process.exitCode = 1;
});
