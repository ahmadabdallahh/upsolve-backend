import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { pool } from '../src/config/database';
import { env } from '../src/config/env';
import { assertDemoAccountsAllowed, assertSafeE2eDatabase, resolveDemoPassword, shouldPrintDemoPassword } from './e2e-guards';

process.env.VERCEL = '1';

interface DemoAccount {
  id?: string;
  role: 'admin' | 'coach' | 'user';
  username: string;
  email: string;
  password: string;
}


// Demo rows are seeded explicitly by this script, not by migration 013.
const DEMO_PASSWORD = resolveDemoPassword(process.env);
const DEMO_ACCOUNTS: DemoAccount[] = [
  { role: 'admin', username: 'rbac_demo_admin', email: 'rbac_demo_admin@example.com', password: DEMO_PASSWORD },
  { role: 'coach', username: 'rbac_demo_coach', email: 'rbac_demo_coach@example.com', password: DEMO_PASSWORD },
  { role: 'user', username: 'rbac_demo_student', email: 'rbac_demo_student@example.com', password: DEMO_PASSWORD },
];

async function seedDemoAccounts(passwordHash: string): Promise<void> {
  for (const account of DEMO_ACCOUNTS) {
    await pool.query(
      `INSERT INTO demo_accounts (role, username, email, password_hash)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (role) DO UPDATE SET
         username = EXCLUDED.username,
         email = EXCLUDED.email,
         password_hash = EXCLUDED.password_hash`,
      [account.role, account.username, account.email, passwordHash],
    );
  }
}

async function loadDemoAccounts(): Promise<DemoAccount[]> {
  const result = await pool.query<Omit<DemoAccount, 'password'>>(
    `SELECT role, username, email
     FROM demo_accounts
     ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'coach' THEN 1 ELSE 2 END`,
  );
  if (result.rows.length !== 3) {
    throw new Error('Expected demo_accounts rows for admin, coach, and user. Run migrations first.');
  }
  return result.rows.map((row) => ({ ...row, password: DEMO_PASSWORD }));
}

async function ensureDemoUser(account: DemoAccount, passwordHash: string): Promise<DemoAccount> {
  const result = await pool.query<DemoAccount>(
    `INSERT INTO users (id, username, email, password_hash, role, is_verified)
     VALUES ($1, $2, $3, $4, $5, true)
     ON CONFLICT (username) DO UPDATE SET
       email = EXCLUDED.email,
       password_hash = EXCLUDED.password_hash,
       role = EXCLUDED.role,
       is_verified = true,
       deactivated_at = NULL,
       updated_at = now()
     RETURNING id, username, email, role`,
    [randomUUID(), account.username, account.email, passwordHash, account.role],
  );
  const row = result.rows[0];
  if (!row) throw new Error(`Could not create demo account ${account.username}`);
  return { ...account, ...row };
}

async function login(agent: ReturnType<typeof request.agent>, email: string, password: string) {
  const tokenResponse = await agent.get('/api/v1/auth/csrf').set('Origin', env.FRONTEND_URL);
  assert.equal(tokenResponse.status, 200);
  const csrf = tokenResponse.body.data.csrfToken as string;
  const loginResponse = await agent.post('/api/v1/auth/login')
    .set('Origin', env.FRONTEND_URL)
    .set('X-CSRF-Token', csrf)
    .send({ identifier: email, password });
  assert.equal(loginResponse.status, 200, JSON.stringify(loginResponse.body));
  return { csrf, body: loginResponse.body };
}

async function main() {
  assert.notEqual(env.NODE_ENV, 'production', 'Run demo accounts only outside production.');
  assertDemoAccountsAllowed(process.env);
  const target = assertSafeE2eDatabase(process.env);
  if (target.remote) {
    console.warn('E2E_ALLOW_REMOTE_DB=true: seeding demo admin/coach/user accounts into a remote database.');
  }
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  await seedDemoAccounts(passwordHash);
  const seededAccounts = await loadDemoAccounts();
  const accounts = await Promise.all(
    seededAccounts.map(async (account) => ensureDemoUser(account, passwordHash)),
  );
  const admin = accounts.find((account) => account.role === 'admin');
  const coach = accounts.find((account) => account.role === 'coach');
  const student = accounts.find((account) => account.role === 'user');
  assert.ok(admin && coach && student, 'demo_accounts must contain admin, coach, and user roles.');
  const { createRuntimeApp } = await import('../src/server');
  const app = createRuntimeApp();
  const adminAgent = request.agent(app);
  const coachAgent = request.agent(app);
  const studentAgent = request.agent(app);
  try {
    const adminLogin = await login(adminAgent, admin.email, admin.password);
    const coachLogin = await login(coachAgent, coach.email, coach.password);
    const studentLogin = await login(studentAgent, student.email, student.password);

    const link = await adminAgent
      .put(`/api/v1/admin/coaches/${coach.id}/students/${student.id}`)
      .set('Origin', env.FRONTEND_URL)
      .set('X-CSRF-Token', adminLogin.csrf)
      .send({ password: admin.password });
    assert.equal(link.status, 200, JSON.stringify(link.body));

    const adminMe = await adminAgent.get('/api/v1/users/me');
    const coachMe = await coachAgent.get('/api/v1/users/me');
    const studentMe = await studentAgent.get('/api/v1/users/me');
    const studentCoaches = await studentAgent.get('/api/v1/users/me/coaches');
    const adminUsers = await adminAgent.get('/api/v1/admin/users?limit=5');
    const coachStudents = await coachAgent.get('/api/v1/coach/students');
    const coachProfile = await coachAgent.get(`/api/v1/coach/students/${student.id}`);
    const coachAnalyses = await coachAgent.get(`/api/v1/coach/students/${student.id}/analyses`);
    const audit = await adminAgent.get(`/api/v1/admin/audit-events?targetUserId=${student.id}&limit=5`);
    const adminAnalyses = await adminAgent.get('/api/v1/admin/analyses?limit=5');

    for (const response of [
      adminMe,
      coachMe,
      studentMe,
      studentCoaches,
      adminUsers,
      coachStudents,
      coachProfile,
      coachAnalyses,
      audit,
      adminAnalyses,
    ]) {
      assert.ok(response.status >= 200 && response.status < 300, `${response.status} ${JSON.stringify(response.body)}`);
    }

    const summary = {
      ...(shouldPrintDemoPassword(process.env) ? { demoPassword: DEMO_PASSWORD } : {}),
      credentialsFromDatabase: accounts.map((account) => ({
        role: account.role,
        username: account.username,
        email: account.email,
        passwordSource: process.env.E2E_DEMO_PASSWORD?.trim() ? 'E2E_DEMO_PASSWORD override' : 'runtime generated',
      })),
      myAccount: {
        admin: {
          role: adminLogin.body.data.user.role,
          username: adminMe.body.data.user.username,
          email: adminMe.body.data.user.email,
          coachIds: adminMe.body.data.coachIds,
        },
        coach: {
          role: coachLogin.body.data.user.role,
          username: coachMe.body.data.user.username,
          email: coachMe.body.data.user.email,
          coachIds: coachMe.body.data.coachIds,
        },
        student: {
          role: studentLogin.body.data.user.role,
          username: studentMe.body.data.user.username,
          email: studentMe.body.data.user.email,
          coachIds: studentMe.body.data.coachIds,
          coaches: studentCoaches.body.data.coaches,
        },
      },
      admin: {
        userCount: adminUsers.body.data.users.length,
        analysisCount: adminAnalyses.body.data.analyses.length,
        latestAuditAction: audit.body.data.events[0]?.action ?? null,
      },
      coach: {
        students: coachStudents.body.data.students,
        profileFieldNames: Object.keys(coachProfile.body.data.student),
        hasEmail: 'email' in coachProfile.body.data.student,
        assignedAnalysisCount: coachAnalyses.body.data.analyses.length,
      },
      link: link.body.data.link,
    };
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await pool.query(
      "DELETE FROM session WHERE sess->>'userId' = ANY($1::text[])",
      [[admin.id!, coach.id!, student.id!]],
    );
    await pool.end();
  }
}

void main();
