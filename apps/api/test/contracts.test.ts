import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let tenantId: string;
let admin: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let customerId: string;
let billingAccountId: string;
const item: Record<string, string> = {};

/** Active catalogue items with prices, inserted directly (the catalogue's own approval flow is tested elsewhere). */
async function seedItem(code: string, chargeType: string, wht: string, price: string | null, period: string | null, status = 'active'): Promise<void> {
  const [row] = await ownerQuery<{ id: string }>(
    `INSERT INTO catalog_item (tenant_id, code, charge_type, unit_code, service_class, supply_type, wht_type, grouping_category, status, active_from)
     VALUES ($1, $2, $3, 'C62', 'saas_subscription', 'own_service', $4, 'licences', $5, $6) RETURNING id`,
    [tenantId, code, chargeType, wht, status, status === 'active' ? '2026-01-01' : null],
  );
  item[code] = row!.id;
  await ownerQuery(`INSERT INTO catalog_item_translation (item_id, tenant_id, lang, name) VALUES ($1, $2, 'hr', $3)`, [row!.id, tenantId, code]);
  if (price) await ownerQuery(`INSERT INTO price_version (tenant_id, item_id, currency, unit_price, billing_period, valid_from) VALUES ($1, $2, 'EUR', $3, $4, '2026-01-01')`, [tenantId, row!.id, price, period]);
}

async function approve(id: string) {
  return finance.post(`/api/approvals/${id}/approve`, {}).expect(201);
}

beforeAll(async () => {
  await resetDatabase();
  const tenant = await seedTenant();
  tenantId = tenant.tenantId;
  t = await createTestApp(tenantId);
  admin = await signIn(t.app, 'admin@example.hr', ['billing_admin']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver']);
  await seedItem('LIC-AGENT', 'recurring', 'licence', '25.00', 'month');
  await seedItem('SUPPORT', 'recurring', 'service', '1200.00', 'year');
  await seedItem('SETUP', 'one_time', 'service', '1500.00', null);
  await seedItem('USG-SMS', 'usage', 'service', '0.035', null);
  await seedItem('NO-PRICE', 'recurring', 'service', null, null);
  const c = await admin.post('/api/customers', { legalName: 'Kupac d.o.o.', country: 'HR', oib: '12345678903', street: 'Ilica 10', postalCode: '10000', city: 'Zagreb' }).expect(201);
  customerId = c.body.id;
  billingAccountId = c.body.billingAccounts[0].id;
});

afterAll(async () => {
  await t?.close();
});

describe('contracts', () => {
  let contractId: string;
  let agentLineId: string;

  it('creates a draft contract with a PO reference', async () => {
    const res = await admin
      .post('/api/contracts', { customerId, billingAccountId, number: 'UG-KUPAC-2026', startDate: '2026-11-01', poNumber: 'PO-77', poValidTo: '2027-10-31' })
      .expect(201);
    contractId = res.body.id;
    expect(res.body).toMatchObject({ status: 'draft', currency: 'EUR', billingFrequency: 'month', proration: 'daily', poNumber: 'PO-77', customerName: 'Kupac d.o.o.' });
    expect((await admin.post('/api/contracts', { customerId, billingAccountId, number: 'UG-KUPAC-2026', startDate: '2026-11-01' }).expect(409)).body.error.code).toBe('duplicate_contract_number');
  });

  it('refuses a billing account of another customer', async () => {
    const other = await admin.post('/api/customers', { legalName: 'Drugi d.o.o.', country: 'HR', oib: '69435151530', street: 'Ilica 1', postalCode: '10000', city: 'Zagreb' }).expect(201);
    const res = await admin.post('/api/contracts', { customerId, billingAccountId: other.body.billingAccounts[0].id, number: 'UG-X', startDate: '2026-11-01' }).expect(422);
    expect(res.body.error.code).toBe('billing_account_mismatch');
  });

  it('accepts only recurring items as lines and one-time items as charges', async () => {
    const usage = await admin.post(`/api/contracts/${contractId}/lines`, { itemId: item['USG-SMS'], quantity: '1', startDate: '2026-11-01' }).expect(422);
    expect(usage.body.error.code).toBe('wrong_charge_type');
    await admin.post(`/api/contracts/${contractId}/charges`, { itemId: item['LIC-AGENT'], quantity: '1', chargeDate: '2026-11-05' }).expect(422);
    const early = await admin.post(`/api/contracts/${contractId}/lines`, { itemId: item['LIC-AGENT'], quantity: '1', startDate: '2026-10-01' }).expect(422);
    expect(early.body.error.code).toBe('outside_contract');
  });

  it('builds a draft with lines, a setup fee and a discount, and previews a month', async () => {
    let res = await admin.post(`/api/contracts/${contractId}/lines`, { itemId: item['LIC-AGENT'], quantity: '10', discountPercent: '30', startDate: '2026-11-01' }).expect(201);
    agentLineId = res.body.lines[0].id;
    await admin.post(`/api/contracts/${contractId}/lines`, { itemId: item['SUPPORT'], quantity: '1', startDate: '2026-11-16' }).expect(201);
    await admin.post(`/api/contracts/${contractId}/charges`, { itemId: item['SETUP'], quantity: '1', unitPrice: '1000.00', chargeDate: '2026-11-03', note: 'Implementacija' }).expect(201);
    res = await admin.post(`/api/contracts/${contractId}/discounts`, { kind: 'fixed', value: '50.00', appliesTo: 'services', validFrom: '2026-11-01', label: 'Popust za vjernost' }).expect(201);
    expect(res.body.lines).toHaveLength(2);

    const nov = (await admin.get(`/api/contracts/${contractId}/charges?month=2026-11`).expect(200)).body;
    expect(nov.problems).toEqual([]);
    expect(nov.period).toEqual({ start: '2026-11-01', end: '2026-11-30' });
    const byCode = Object.fromEntries(nov.recurring.map((c: { itemCode: string }) => [c.itemCode, c]));
    // 10 × 25.00 = 250.00, less 30 % = 175.00
    expect(byCode['LIC-AGENT']).toMatchObject({ grossAmount: '250.00', discountAmount: '75.00', netAmount: '175.00', whtType: 'licence', priceSource: 'catalogue' });
    // 1200 a year = 100 a month; from 16 Nov = 15/30 days = 50.00
    expect(byCode['SUPPORT']).toMatchObject({ unitPrice: '100', fraction: '0.5', netAmount: '50.00', explanation: '1 × 100 × 15/30 days' });
    expect(nov.oneTime).toEqual([expect.objectContaining({ itemCode: 'SETUP', netAmount: '1000.00', priceSource: 'contract' })]);
    expect(nov.discounts).toEqual([expect.objectContaining({ label: 'Popust za vjernost', value: '50.000000' })]);

    const dec = (await admin.get(`/api/contracts/${contractId}/charges?month=2026-12`).expect(200)).body;
    expect(dec.oneTime).toEqual([]);
    expect(dec.recurring.map((c: { netAmount: string }) => c.netAmount).sort()).toEqual(['100.00', '175.00']);
  });

  it('refuses activation while an item has no price, then activates after a second person approves', async () => {
    const res = await admin.post(`/api/contracts/${contractId}/lines`, { itemId: item['NO-PRICE'], quantity: '1', startDate: '2026-11-01' }).expect(201);
    const noPriceLine = res.body.lines.find((l: { itemCode: string }) => l.itemCode === 'NO-PRICE').id;
    const refused = await admin.post(`/api/contracts/${contractId}/activation-requests`, { reason: 'signed' }).expect(422);
    expect(refused.body.error.code).toBe('contract_not_billable');
    expect(refused.body.error.details[0].message).toContain('NO-PRICE has no EUR price');
    await admin.delete(`/api/contracts/${contractId}/lines/${noPriceLine}`).expect(200);

    const req = await admin.post(`/api/contracts/${contractId}/activation-requests`, { reason: 'signed' }).expect(201);
    expect((await admin.get(`/api/contracts/${contractId}`)).body.status).toBe('draft');
    await approve(req.body.id);
    expect((await admin.get(`/api/contracts/${contractId}`)).body.status).toBe('active');
  });

  it('refuses direct edits to an active contract but lets the PO reference change', async () => {
    const edit = await admin.post(`/api/contracts/${contractId}/lines`, { itemId: item['LIC-AGENT'], quantity: '1', startDate: '2026-12-01' }).expect(409);
    expect(edit.body.error.code).toBe('contract_not_draft');
    const po = await admin.patch(`/api/contracts/${contractId}/po`, { poNumber: 'PO-78', poValidTo: null }).expect(200);
    expect(po.body).toMatchObject({ poNumber: 'PO-78', poValidTo: null });
  });

  it('changes a quantity through an approved amendment by ending the old line and starting a new one', async () => {
    const req = await admin
      .post(`/api/contracts/${contractId}/amendment-requests`, { changes: [{ op: 'change_quantity', lineId: agentLineId, quantity: '12', from: '2026-12-16' }], reason: 'two more agents' })
      .expect(201);
    await approve(req.body.id);
    const c = (await admin.get(`/api/contracts/${contractId}`)).body;
    const agents = c.lines.filter((l: { itemCode: string }) => l.itemCode === 'LIC-AGENT');
    expect(agents).toEqual([
      expect.objectContaining({ id: agentLineId, quantity: '10.000000', endDate: '2026-12-15' }),
      expect.objectContaining({ quantity: '12.000000', startDate: '2026-12-16', endDate: null, replacesLineId: agentLineId, discountPercent: '30.0000' }),
    ]);
    const dec = (await admin.get(`/api/contracts/${contractId}/charges?month=2026-12`).expect(200)).body;
    const lic = dec.recurring.filter((r: { itemCode: string }) => r.itemCode === 'LIC-AGENT').map((r: { explanation: string; netAmount: string }) => `${r.explanation} = ${r.netAmount}`);
    // 10 × 25 × 15/31 = 120.97 − 30 % (36.29) = 84.68; 12 × 25 × 16/31 = 154.84 − 30 % (46.45) = 108.39
    expect(lic).toEqual(['10 × 25 × 15/31 days − 30 % = 84.68', '12 × 25 × 16/31 days − 30 % = 108.39']);
  });

  it('refuses a change that would reach back into an invoiced period', async () => {
    // Simulate the invoice run having billed November.
    await ownerQuery(`UPDATE contract_line SET billed_through = '2026-11-30' WHERE contract_id = $1 AND start_date <= '2026-11-30'`, [contractId]);
    const res = await admin
      .post(`/api/contracts/${contractId}/amendment-requests`, { changes: [{ op: 'add_line', itemId: item['LIC-AGENT'], quantity: '1', startDate: '2026-11-20' }], reason: 'late add' })
      .expect(422);
    expect(res.body.error.code).toBe('already_invoiced');
  });

  it('ends the contract, closing open lines and discounts', async () => {
    const req = await admin.post(`/api/contracts/${contractId}/amendment-requests`, { changes: [{ op: 'end_contract', endDate: '2027-06-30' }], reason: 'customer gave notice' }).expect(201);
    await approve(req.body.id);
    const c = (await admin.get(`/api/contracts/${contractId}`)).body;
    expect(c.endDate).toBe('2027-06-30');
    expect(c.lines.every((l: { endDate: string | null }) => l.endDate !== null && l.endDate <= '2027-06-30')).toBe(true);
    expect(c.discounts[0].validTo).toBe('2027-06-30');
    expect((await admin.get(`/api/contracts/${contractId}/charges?month=2027-07`)).body.period).toBeNull();
  });

  it('starts quarterly periods from the contract start month and scales a monthly price', async () => {
    const q = await admin.post('/api/contracts', { customerId, billingAccountId, number: 'UG-Q', startDate: '2026-11-01', billingFrequency: 'quarter' }).expect(201);
    await admin.post(`/api/contracts/${q.body.id}/lines`, { itemId: item['LIC-AGENT'], quantity: '2', startDate: '2026-11-01' }).expect(201);
    const nov = (await admin.get(`/api/contracts/${q.body.id}/charges?month=2026-11`)).body;
    expect(nov.period).toEqual({ start: '2026-11-01', end: '2027-01-31' });
    expect(nov.recurring[0]).toMatchObject({ unitPrice: '75', netAmount: '150.00' });
    expect((await admin.get(`/api/contracts/${q.body.id}/charges?month=2026-12`)).body.period).toBeNull();
  });

  it('lists a customer’s contracts and keeps an audit trail', async () => {
    const list = (await admin.get(`/api/contracts?customerId=${customerId}`).expect(200)).body;
    expect(list.map((c: { number: string }) => c.number).sort()).toEqual(['UG-KUPAC-2026', 'UG-Q']);
    const audit = await ownerQuery<{ action: string }>(`SELECT action FROM audit_event WHERE entity_type = 'contract' AND entity_id = $1 ORDER BY seq`, [contractId]);
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['contract.created', 'contract.activated', 'contract.amended', 'contract.po_changed']));
  });
});
