import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBreakGlassAccount } from '../src/auth/break-glass.js';
import { totpCode, currentStep } from '../src/auth/totp.js';
import { SecretBox } from '../src/common/crypto/secret-box.js';
import { DEV_SECRETS_KEY } from '../src/infra/config/config.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { appDatabase, ownerQuery, resetDatabase, seedTenant, type SeededTenant } from './helpers/db.js';

let t: TestApp;
let tenant: SeededTenant;
const FINANCE_GROUP = '11111111-1111-4111-8111-111111111111';
const AUDITOR_GROUP = '22222222-2222-4222-8222-222222222222';

function claims(over: Partial<{ oid: string; groups: string[]; amr: string[]; tid: string; groupsOverage: boolean }> = {}) {
  const oid = over.oid ?? 'oid-ana';
  const email = oid === 'oid-ana' ? 'Ana@Example.hr' : `${oid}@example.hr`;
  return { oid, tid: 'dir-1', email, name: 'Ana Anić', groups: [FINANCE_GROUP], groupsOverage: false, amr: ['pwd', 'mfa'], ...over };
}

async function entraSignIn(c: ReturnType<typeof claims>) {
  t.oidc.next = c;
  const login = await request(t.app.getHttpServer()).get('/api/auth/login?returnTo=/invoices').expect(302);
  expect(login.headers.location).toContain('login.example');
  const [row] = await ownerQuery<{ state: string }>('SELECT state FROM oidc_login ORDER BY created_at DESC LIMIT 1');
  return request(t.app.getHttpServer()).get(`/api/auth/callback?code=abc&state=${encodeURIComponent(row!.state)}`).expect(302);
}

beforeAll(async () => {
  await resetDatabase();
  tenant = await seedTenant();
  await ownerQuery(`INSERT INTO entra_group_role (tenant_id, group_id, role_code, group_name) VALUES ($1, $2, 'finance_approver', 'ERP Finance'), ($1, $3, 'auditor', 'ERP Audit')`, [
    tenant.tenantId,
    FINANCE_GROUP,
    AUDITOR_GROUP,
  ]);
  t = await createTestApp(tenant.tenantId);
});

afterAll(async () => {
  await t?.close();
});

describe('session guard', () => {
  it('refuses requests without a session', async () => {
    const res = await request(t.app.getHttpServer()).get('/api/auth/me').expect(401);
    expect(res.body.error.code).toBe('unauthenticated');
  });

  it('lets health through without a session', async () => {
    await request(t.app.getHttpServer()).get('/health').expect(200);
  });
});

describe('Entra sign-in', () => {
  it('signs in a user with a mapped group and MFA, then provisions the user', async () => {
    const res = await entraSignIn(claims());
    expect(res.headers.location).toBe('http://localhost:5173/invoices');
    const cookie = res.headers['set-cookie']![0]!;
    expect(cookie).toMatch(/erp_session=.+; .*HttpOnly/);
    const me = await request(t.app.getHttpServer()).get('/api/auth/me').set('Cookie', cookie).expect(200);
    expect(me.body).toMatchObject({ email: 'ana@example.hr', roles: ['finance_approver'], method: 'entra' });
  });

  it('refuses a user without any mapped group', async () => {
    const res = await entraSignIn(claims({ oid: 'oid-nogroup', groups: ['33333333-3333-4333-8333-333333333333'] }));
    expect(res.headers.location).toContain('/signin?error=no_role');
  });

  it('requires MFA for finance roles but not for the read-only auditor', async () => {
    expect((await entraSignIn(claims({ amr: ['pwd'] }))).headers.location).toContain('error=mfa_required');
    expect((await entraSignIn(claims({ oid: 'oid-aud', groups: [AUDITOR_GROUP], amr: ['pwd'] }))).headers.location).toBe('http://localhost:5173/invoices');
  });

  it('refuses tokens from another directory and incomplete group lists', async () => {
    expect((await entraSignIn(claims({ tid: 'other' }))).headers.location).toContain('error=wrong_directory');
    expect((await entraSignIn(claims({ groupsOverage: true }))).headers.location).toContain('error=groups_overage');
  });

  it('refuses an unknown or replayed state', async () => {
    const res = await request(t.app.getHttpServer()).get('/api/auth/callback?code=abc&state=nope').expect(302);
    expect(res.headers.location).toContain('error=login_expired');
  });

  it('refuses a disabled user and drops their sessions', async () => {
    const res = await entraSignIn(claims({ oid: 'oid-bob' }));
    const cookie = res.headers['set-cookie']![0]!;
    await ownerQuery(`UPDATE app_user SET status = 'disabled' WHERE entra_oid = 'oid-bob'`);
    await request(t.app.getHttpServer()).get('/api/auth/me').set('Cookie', cookie).expect(401);
    expect((await entraSignIn(claims({ oid: 'oid-bob' }))).headers.location).toContain('error=user_disabled');
  });

  it('keeps the return path on this site', async () => {
    t.oidc.next = claims();
    await request(t.app.getHttpServer()).get('/api/auth/login?returnTo=//evil.example').expect(302);
    const [row] = await ownerQuery<{ return_to: string }>('SELECT return_to FROM oidc_login ORDER BY created_at DESC LIMIT 1');
    expect(row!.return_to).toBe('/');
  });
});

describe('CSRF and logout', () => {
  it('requires the CSRF header on state-changing requests and revokes the session on logout', async () => {
    const s = await signIn(t.app, 'csrf@example.hr', ['org_owner']);
    const noHeader = await s.agent.post('/api/auth/logout').expect(403);
    expect(noHeader.body.error.code).toBe('csrf');
    await s.post('/api/auth/logout').expect(200);
    await s.get('/api/auth/me').expect(401);
  });
});

describe('roles', () => {
  it('refuses a route that needs another role', async () => {
    const s = await signIn(t.app, 'op@example.hr', ['billing_operator']);
    const res = await s.get('/api/admin/users').expect(403);
    expect(res.body.error.code).toBe('missing_role');
  });

  it('changes the group-to-role map only after a second owner approves', async () => {
    const maker = await signIn(t.app, 'owner1@example.hr', ['org_owner']);
    const checker = await signIn(t.app, 'owner2@example.hr', ['org_owner']);
    const groupId = '44444444-4444-4444-8444-444444444444';
    const proposed = await maker.post('/api/admin/group-roles', { groupId, roleCode: 'treasury', groupName: 'ERP Treasury', reason: 'New treasury team' }).expect(201);
    expect((await maker.get('/api/admin/group-roles').expect(200)).body.some((r: { group_id: string }) => r.group_id === groupId)).toBe(false);
    expect((await maker.post(`/api/approvals/${proposed.body.id}/approve`).expect(403)).body.error.code).toBe('self_approval');
    await checker.post(`/api/approvals/${proposed.body.id}/approve`, { note: 'ok' }).expect(201);
    expect((await maker.get('/api/admin/group-roles').expect(200)).body.some((r: { group_id: string }) => r.group_id === groupId)).toBe(true);
  });
});

describe('break-glass', () => {
  let secret: string;
  beforeAll(async () => {
    const db = appDatabase();
    const created = await db.withTenant(tenant.tenantId, { type: 'system', id: null }, (c) =>
      createBreakGlassAccount(c.trx, new SecretBox(DEV_SECRETS_KEY), {
        tenantId: tenant.tenantId,
        email: 'bg@example.hr',
        displayName: 'BG',
        password: 'correct horse battery staple',
        roles: ['org_owner'],
      }),
    );
    secret = created.totpSecret;
    await db.close();
  });

  const post = (body: object) => request(t.app.getHttpServer()).post('/api/auth/break-glass').send(body);

  it('signs in with password and TOTP, refuses a replayed code, and audits the use', async () => {
    const code = totpCode(secret, currentStep());
    const ok = await post({ email: 'bg@example.hr', password: 'correct horse battery staple', totp: code }).expect(200);
    expect(ok.headers['set-cookie']![0]).toContain('erp_session=');
    await post({ email: 'bg@example.hr', password: 'correct horse battery staple', totp: code }).expect(403);
    const audit = await ownerQuery(`SELECT 1 FROM audit_event WHERE action = 'auth.break_glass_sign_in'`);
    expect(audit).toHaveLength(1);
  });

  it('locks the account after five failures', async () => {
    for (let i = 0; i < 5; i++) await post({ email: 'bg@example.hr', password: 'wrong password!!', totp: '000000' }).expect(403);
    const res = await post({ email: 'bg@example.hr', password: 'correct horse battery staple', totp: totpCode(secret, currentStep() + 1) }).expect(403);
    expect(res.body.error.code).toBe('locked');
  });

  it('answers the same for an unknown account', async () => {
    const res = await post({ email: 'nobody@example.hr', password: 'whatever whatever', totp: '123456' }).expect(403);
    expect(res.body.error.code).toBe('sign_in_failed');
  });
});

describe('development login', () => {
  it('is refused when disabled', async () => {
    const other = await createTestApp(tenant.tenantId, { AUTH_DEV_LOGIN: 'false' });
    const res = await request(other.app.getHttpServer()).post('/api/auth/dev-login').send({ email: 'x@example.hr', roles: ['org_owner'] }).expect(403);
    expect(res.body.error.code).toBe('dev_login_disabled');
    await other.close();
  });
});
