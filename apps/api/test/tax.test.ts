import { LAUNCH_RULES } from '@erp/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VIES_CLIENT, type ViesClient } from '../src/customers/vies.client.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let taxManager: Awaited<ReturnType<typeof signIn>>;
let ceo: Awaited<ReturnType<typeof signIn>>;
let cfo: Awaited<ReturnType<typeof signIn>>;
let admin: Awaited<ReturnType<typeof signIn>>;

// Only VAT number SI12345678 is "valid" in this fake VIES.
const fakeVies: ViesClient = {
  async check(_country, number) {
    return number === '12345678'
      ? { status: 'valid', reference: 'WAPI-1', name: 'SLO D.O.O.', checkedAt: new Date() }
      : { status: 'invalid', reference: 'WAPI-2', name: null, checkedAt: new Date() };
  },
};

const proposal = (validFrom: string, rules: unknown = LAUNCH_RULES) => ({ validFrom, note: 'Launch pack, adviser draft', rules, reason: 'initial tax rules' });

beforeAll(async () => {
  await resetDatabase();
  const tenant = await seedTenant();
  t = await createTestApp(tenant.tenantId, {}, [[VIES_CLIENT, fakeVies]]);
  taxManager = await signIn(t.app, 'tax@example.hr', ['tax_manager']);
  ceo = await signIn(t.app, 'ceo@example.hr', ['org_owner']);
  cfo = await signIn(t.app, 'cfo@example.hr', ['org_owner']);
  admin = await signIn(t.app, 'admin@example.hr', ['billing_admin']);
});

afterAll(async () => {
  await t?.close();
});

describe('tax rule sets', () => {
  it('shows the draft launch pack with every scenario passing', async () => {
    const res = await taxManager.get('/api/tax/launch-pack').expect(200);
    expect(res.body.rules.map((r: { id: string }) => r.id)).toEqual(['HR-B2B-STANDARD', 'EU-B2B-REVERSE-CHARGE', 'NON-EU-B2B-OUTSIDE-SCOPE']);
    expect(res.body.scenarios.every((s: { passed: boolean }) => s.passed)).toBe(true);
  });

  it('refuses a rule set that breaks an approved scenario', async () => {
    // Charging Croatian VAT to Slovenian businesses would break the reverse-charge scenarios.
    const broken = LAUNCH_RULES.map((r) => (r.id === 'EU-B2B-REVERSE-CHARGE' ? { ...r, category: 'S', rate: '25', requiresValidVatId: false, wordingKeys: [], exemptionCode: undefined } : r));
    const res = await taxManager.post('/api/tax/rule-sets', proposal('2026-01-01', broken)).expect(422);
    expect(res.body.error.code).toBe('scenarios_failed');
    expect(res.body.error.details.length).toBeGreaterThan(0);
  });

  it('refuses a malformed rule', async () => {
    const res = await taxManager.post('/api/tax/rule-sets', proposal('2026-01-01', [{ id: 'X' }])).expect(422);
    expect(res.body.error.code).toBe('validation_failed');
  });

  it('publishes only after an organization owner other than the requester approves', async () => {
    const req = await ceo.post('/api/tax/rule-sets', proposal('2026-01-01')).expect(201);
    expect((await ceo.get('/api/tax/rule-sets')).body).toHaveLength(0);

    const self = await ceo.post(`/api/approvals/${req.body.id}/approve`, {}).expect(403);
    expect(self.body.error.code).toBe('self_approval');
    const notOwner = await taxManager.post(`/api/approvals/${req.body.id}/approve`, {}).expect(403);
    expect(notOwner.body.error.code).toBe('missing_approver_role');

    await cfo.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const sets = (await taxManager.get('/api/tax/rule-sets')).body;
    expect(sets).toEqual([expect.objectContaining({ version: 1, validFrom: '2026-01-01', approvalId: req.body.id })]);
  });

  it('refuses a new set that starts on or before the latest one', async () => {
    const res = await taxManager.post('/api/tax/rule-sets', proposal('2026-01-01')).expect(422);
    expect(res.body.error.code).toBe('version_order');
  });

  it('runs the scenarios against the set in force on a date', async () => {
    const before = (await taxManager.get('/api/tax/scenarios?date=2025-12-31').expect(200)).body;
    expect(before).toEqual({ ruleSetVersion: null, results: [] });
    const after = (await taxManager.get('/api/tax/scenarios?date=2026-06-01').expect(200)).body;
    expect(after.ruleSetVersion).toBe(1);
    expect(after.results.every((s: { passed: boolean }) => s.passed)).toBe(true);
  });

  it('keeps published rule sets immutable in the database', async () => {
    await expect(ownerQuery(`UPDATE tax_rule_set SET note = 'changed'`)).rejects.toThrow(/append-only/);
    await expect(ownerQuery(`DELETE FROM tax_rule_set`)).rejects.toThrow(/append-only/);
  });
});

describe('tax decisions per customer', () => {
  let itemId: string;
  const decide = (customerId: string, date = '2026-06-01') => taxManager.get(`/api/tax/decide?customerId=${customerId}&itemId=${itemId}&date=${date}`).expect(200);

  beforeAll(async () => {
    const item = await admin
      .post('/api/catalog/items', { code: 'SAAS-SEAT', chargeType: 'recurring', unitCode: 'MON', serviceClass: 'saas_subscription', supplyType: 'own_service', whtType: 'licence', groupingCategory: 'licences', translations: [{ lang: 'hr', name: 'Licenca' }] })
      .expect(201);
    itemId = item.body.id;
  });

  it('charges 25 % VAT to a Croatian business', async () => {
    const c = await admin.post('/api/customers', { legalName: 'Kupac d.o.o.', country: 'HR', oib: '12345678903', street: 'Ilica 10', postalCode: '10000', city: 'Zagreb' }).expect(201);
    const d = (await decide(c.body.id)).body;
    expect(d).toMatchObject({ status: 'decided', ruleSetVersion: 1, ruleId: 'HR-B2B-STANDARD', category: 'S', rate: '25' });
  });

  it('reverse-charges a Slovenian business only with a VAT ID that VIES confirmed', async () => {
    const c = await admin.post('/api/customers', { legalName: 'SLO d.o.o.', country: 'SI', vatId: 'SI12345678', street: 'Slovenska 1', postalCode: '1000', city: 'Ljubljana' }).expect(201);
    const unchecked = (await decide(c.body.id)).body;
    expect(unchecked).toMatchObject({ status: 'review_required', reasons: ['vat_id_not_valid'] });

    await admin.post(`/api/customers/${c.body.id}/vies-check`).expect(201);
    const checked = (await decide(c.body.id)).body;
    expect(checked).toMatchObject({ status: 'decided', category: 'AE', rate: '0', wordingKeys: ['vat.reverse_charge_art17'] });
  });

  it('treats a Serbian business as outside the scope of Croatian VAT', async () => {
    const c = await admin.post('/api/customers', { legalName: 'Srb d.o.o.', country: 'RS', taxId: '100000001', street: 'Knez Mihailova 1', postalCode: '11000', city: 'Beograd' }).expect(201);
    expect((await decide(c.body.id)).body).toMatchObject({ status: 'decided', category: 'O', rate: '0' });
  });

  it('asks for review when no rule set covers the date', async () => {
    const c = (await admin.get('/api/customers')).body[0];
    expect((await decide(c.id, '2025-06-01')).body).toMatchObject({ status: 'review_required', reasons: ['no_rule_set'] });
  });
});
