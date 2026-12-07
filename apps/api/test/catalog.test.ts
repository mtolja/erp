import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let admin: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let tax: Awaited<ReturnType<typeof signIn>>;

const licence = {
  code: 'LIC-AGENT',
  chargeType: 'recurring',
  unitCode: 'MON',
  serviceClass: 'saas_subscription',
  supplyType: 'own_service',
  whtType: 'licence',
  groupingCategory: 'licences',
  translations: [{ lang: 'hr', name: 'Licenca agenta' }],
};

async function approve(id: string, who = finance) {
  return who.post(`/api/approvals/${id}/approve`, { note: 'ok' }).expect(201);
}

beforeAll(async () => {
  await resetDatabase();
  const tenant = await seedTenant();
  t = await createTestApp(tenant.tenantId);
  admin = await signIn(t.app, 'admin@example.hr', ['billing_admin']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver']);
  tax = await signIn(t.app, 'tax@example.hr', ['tax_manager']);
});

afterAll(async () => {
  await t?.close();
});

describe('catalogue items', () => {
  let itemId: string;

  it('creates a draft item', async () => {
    const res = await admin.post('/api/catalog/items', licence).expect(201);
    itemId = res.body.id;
    expect(res.body).toMatchObject({ code: 'LIC-AGENT', status: 'draft', whtType: 'licence', names: { hr: 'Licenca agenta' } });
  });

  it('refuses a duplicate code and inconsistent classification', async () => {
    expect((await admin.post('/api/catalog/items', licence).expect(409)).body.error.code).toBe('duplicate_code');
    const usageAsLicence = { ...licence, code: 'USG-MIN', chargeType: 'usage', unitCode: 'MIN', serviceClass: 'telecom_resale', supplyType: 'resold_channel' };
    const res = await admin.post('/api/catalog/items', usageAsLicence).expect(422);
    expect(res.body.error.details[0].field).toBe('whtType');
  });

  it('lets only editors create items', async () => {
    const op = await signIn(t.app, 'op@example.hr', ['billing_operator']);
    await op.post('/api/catalog/items', { ...licence, code: 'X1' }).expect(403);
    await op.get('/api/catalog/items').expect(200);
  });

  it('activates only with HR and EN names and a second person', async () => {
    const missing = await admin.post(`/api/catalog/items/${itemId}/activation-requests`, { activeFrom: '2027-01-01', reason: 'go-live' }).expect(422);
    expect(missing.body.error.code).toBe('missing_translation');
    await admin.patch(`/api/catalog/items/${itemId}`, { translations: [{ lang: 'en', name: 'Agent licence' }] }).expect(200);
    const req = await admin.post(`/api/catalog/items/${itemId}/activation-requests`, { activeFrom: '2027-01-01', reason: 'go-live' }).expect(201);
    expect((await admin.get(`/api/catalog/items/${itemId}`)).body.status).toBe('draft');
    await approve(req.body.id);
    expect((await admin.get(`/api/catalog/items/${itemId}`)).body).toMatchObject({ status: 'active', activeFrom: '2027-01-01' });
  });

  it('changes the classification of an active item only through approval', async () => {
    const direct = await admin.patch(`/api/catalog/items/${itemId}`, { classification: { serviceClass: 'saas_subscription', supplyType: 'own_service', whtType: 'service' } }).expect(409);
    expect(direct.body.error.code).toBe('needs_approval');
    const req = await admin
      .post(`/api/catalog/items/${itemId}/classification-requests`, { serviceClass: 'saas_subscription', supplyType: 'own_service', whtType: 'service', reason: 'adviser says service' })
      .expect(201);
    expect(req.body.currentValue).toMatchObject({ whtType: 'licence' });
    await approve(req.body.id, tax);
    expect((await admin.get(`/api/catalog/items/${itemId}`)).body.whtType).toBe('service');
  });

  it('adds price versions in order and closes the previous one', async () => {
    const first = await admin.post(`/api/catalog/items/${itemId}/price-requests`, { currency: 'EUR', unitPrice: '25.00', billingPeriod: 'month', validFrom: '2027-01-01', reason: 'list price' }).expect(201);
    await approve(first.body.id);
    const second = await admin.post(`/api/catalog/items/${itemId}/price-requests`, { currency: 'EUR', unitPrice: '27.50', billingPeriod: 'month', validFrom: '2027-07-01', reason: 'increase' }).expect(201);
    expect(second.body.currentValue).toMatchObject({ unitPrice: '25.000000' });
    await approve(second.body.id);
    const item = (await admin.get(`/api/catalog/items/${itemId}`)).body;
    expect(item.prices).toEqual([
      expect.objectContaining({ unitPrice: '27.500000', validFrom: '2027-07-01', validTo: null }),
      expect.objectContaining({ unitPrice: '25.000000', validFrom: '2027-01-01', validTo: '2027-06-30' }),
    ]);
    const backdated = await admin.post(`/api/catalog/items/${itemId}/price-requests`, { currency: 'EUR', unitPrice: '20.00', billingPeriod: 'month', validFrom: '2027-03-01', reason: 'oops' }).expect(409);
    expect(backdated.body.error.code).toBe('version_order');
  });

  it('refuses amounts that are not decimal strings and the price approver must be finance', async () => {
    await admin.post(`/api/catalog/items/${itemId}/price-requests`, { currency: 'EUR', unitPrice: 30, billingPeriod: 'month', validFrom: '2028-01-01', reason: 'x' }).expect(422);
    const req = await admin.post(`/api/catalog/items/${itemId}/price-requests`, { currency: 'EUR', unitPrice: '30.00', billingPeriod: 'month', validFrom: '2028-01-01', reason: 'yearly' }).expect(201);
    expect((await tax.post(`/api/approvals/${req.body.id}/approve`).expect(403)).body.error.code).toBe('missing_approver_role');
  });

  it('records KPD codes with a source and refuses malformed codes', async () => {
    await admin.post(`/api/catalog/items/${itemId}/kpd-requests`, { kpdCode: '582936', validFrom: '2027-01-01', source: 'adviser', reason: 'x' }).expect(422);
    const req = await admin.post(`/api/catalog/items/${itemId}/kpd-requests`, { kpdCode: '58.29.36', validFrom: '2027-01-01', source: 'tax adviser letter', reason: 'initial mapping' }).expect(201);
    await approve(req.body.id, tax);
    const item = (await admin.get(`/api/catalog/items/${itemId}`)).body;
    expect(item.kpd[0]).toMatchObject({ kpdCode: '58.29.36', kpdVersion: 'KPD2025', source: 'tax adviser letter' });
  });

  it('keeps the full change history in the audit trail', async () => {
    const history = await admin.get(`/api/audit?entityType=catalog_item&entityId=${itemId}`).expect(200);
    const actions = history.body.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['catalog.item.created', 'catalog.item.activated', 'catalog.item.reclassified', 'catalog.price.added', 'catalog.kpd.added']));
  });
});
