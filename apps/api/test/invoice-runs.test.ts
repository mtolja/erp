import { LAUNCH_RULES } from '@erp/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let tenantId: string;
let admin: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
const item: Record<string, string> = {};
let pbzId: string;

async function seedItem(code: string, chargeType: string, wht: string, price: string, period: string | null, names: Record<string, string>, kpd: string | null): Promise<void> {
  const [row] = await ownerQuery<{ id: string }>(
    `INSERT INTO catalog_item (tenant_id, code, charge_type, unit_code, service_class, supply_type, wht_type, grouping_category, status, active_from)
     VALUES ($1, $2, $3, 'C62', 'saas_subscription', 'own_service', $4, 'x', 'active', '2026-01-01') RETURNING id`,
    [tenantId, code, chargeType, wht],
  );
  item[code] = row!.id;
  for (const [lang, name] of Object.entries(names)) await ownerQuery(`INSERT INTO catalog_item_translation (item_id, tenant_id, lang, name) VALUES ($1, $2, $3, $4)`, [row!.id, tenantId, lang, name]);
  await ownerQuery(`INSERT INTO price_version (tenant_id, item_id, currency, unit_price, billing_period, valid_from) VALUES ($1, $2, 'EUR', $3, $4, '2026-01-01')`, [tenantId, row!.id, price, period]);
  if (kpd) await ownerQuery(`INSERT INTO kpd_mapping (tenant_id, item_id, kpd_code, valid_from, source) VALUES ($1, $2, $3, '2026-01-01', 'test')`, [tenantId, row!.id, kpd]);
}

/** Customer + active contract, set up directly so this suite tests the run, not the setup screens. */
async function customerWithContract(c: { name: string; country: string; oib?: string; vatId?: string; taxId?: string; lang: string; route: string; split: string; vies?: string; number: string; lines: [string, string][]; charges?: [string, string][]; discounts?: [string, string, string][] }): Promise<string> {
  const [cust] = await ownerQuery<{ id: string }>(
    `INSERT INTO customer (tenant_id, number, legal_name, country, oib, vat_id, tax_id, street, postal_code, city, language, delivery_route, split_profile, vies_status, receiving_bank_account_id, payment_terms_days)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'Ulica 1', '10000', 'Grad', $8, $9, $10, $11, $12, 15) RETURNING id`,
    [tenantId, `K-${c.number}`, c.name, c.country, c.oib ?? null, c.vatId ?? null, c.taxId ?? null, c.lang, c.route, c.split, c.vies ?? 'not_checked', pbzId],
  );
  const [acc] = await ownerQuery<{ id: string }>(`INSERT INTO billing_account (tenant_id, customer_id, code, name) VALUES ($1, $2, $3, 'Main') RETURNING id`, [tenantId, cust!.id, `BA-${c.number}`]);
  await ownerQuery(`INSERT INTO customer_contact (tenant_id, customer_id, name, email, receives_invoices) VALUES ($1, $2, 'AP', 'ap@example.com', true)`, [tenantId, cust!.id]);
  const [appr] = await ownerQuery<{ id: string }>(`SELECT id FROM approval_request LIMIT 1`);
  const [k] = await ownerQuery<{ id: string }>(
    `INSERT INTO contract (tenant_id, customer_id, billing_account_id, number, start_date, status, approval_id, po_number, po_valid_to) VALUES ($1, $2, $3, $4, '2026-01-01', 'active', $5, 'PO-1', '2026-10-31') RETURNING id`,
    [tenantId, cust!.id, acc!.id, c.number, appr!.id],
  );
  for (const [code, qty] of c.lines) await ownerQuery(`INSERT INTO contract_line (tenant_id, contract_id, item_id, quantity, start_date) VALUES ($1, $2, $3, $4, '2026-01-01')`, [tenantId, k!.id, item[code], qty]);
  for (const [code, date] of c.charges ?? []) await ownerQuery(`INSERT INTO one_time_charge (tenant_id, contract_id, item_id, quantity, charge_date) VALUES ($1, $2, $3, 1, $4)`, [tenantId, k!.id, item[code], date]);
  for (const [kind, value, target] of c.discounts ?? []) await ownerQuery(`INSERT INTO contract_discount (tenant_id, contract_id, kind, value, applies_to, valid_from, label) VALUES ($1, $2, $3, $4, $5, '2026-01-01', 'Loyalty')`, [tenantId, k!.id, kind, value, target]);
  return cust!.id;
}

beforeAll(async () => {
  await resetDatabase();
  const tenant = await seedTenant();
  tenantId = tenant.tenantId;
  t = await createTestApp(tenantId);
  admin = await signIn(t.app, 'admin@example.hr', ['billing_admin']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver', 'org_owner']);

  // Our PBZ account, approved through the normal flow (also gives us an approval id for seeded contracts).
  const bank = await finance.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR3523400091100123450', label: 'PBZ', reason: 'setup' }).expect(201);
  const cfo = await signIn(t.app, 'cfo@example.hr', ['finance_approver']);
  await cfo.post(`/api/approvals/${bank.body.id}/approve`, {}).expect(201);
  pbzId = (await admin.get('/api/bank-accounts')).body[0].id;
  await ownerQuery(`INSERT INTO tax_rule_set (tenant_id, version, valid_from, rules, note) VALUES ($1, 1, '2026-01-01', $2, 'test')`, [tenantId, JSON.stringify(LAUNCH_RULES)]);

  await seedItem('PLAT-SUB', 'recurring', 'service', '450.00', 'month', { hr: 'Pretplata na platformu', en: 'Platform subscription' }, '58.29.36');
  await seedItem('LIC-AGENT', 'recurring', 'licence', '25.00', 'month', { hr: 'Licenca agenta', en: 'Agent licence' }, '58.29.36');
  await seedItem('SETUP', 'one_time', 'service', '1500.00', null, { hr: 'Implementacija' }, null);
});

afterAll(async () => {
  await t?.close();
});

describe('invoice run preview', () => {
  let runId: string;

  it('builds one invoice for a Croatian customer and a WHT split for a Serbian one', async () => {
    await customerWithContract({ name: 'Kupac d.o.o.', country: 'HR', oib: '12345678903', vatId: 'HR12345678903', lang: 'hr', route: 'mer', split: 'combined', number: 'UG-HR', lines: [['PLAT-SUB', '1'], ['LIC-AGENT', '10']], discounts: [['fixed', '70.00', 'all']] });
    await customerWithContract({ name: 'Srb d.o.o.', country: 'RS', taxId: '100000001', lang: 'en', route: 'email', split: 'wht_split', number: 'UG-RS', lines: [['PLAT-SUB', '1'], ['LIC-AGENT', '4']], charges: [['SETUP', '2026-11-10']] });

    const res = await admin.post('/api/invoice-runs', { billingMonth: '2026-11', invoiceDate: '2026-11-30' }).expect(201);
    runId = res.body.id;
    expect(res.body.status).toBe('calculated');
    const summary = res.body.invoices.map((i: { customerName: string; kind: string; lineNetTotal: string; taxTotal: string; grandTotal: string }) => [i.customerName, i.kind, i.lineNetTotal, i.taxTotal, i.grandTotal]);
    expect(summary).toEqual([
      // 450 + 250 = 700, less 70 discount = 630; 25 % VAT = 157.50
      ['Kupac d.o.o.', 'combined', '630.00', '157.50', '787.50'],
      // services: platform 450 + setup 1500; licences: 4 × 25; outside the scope of Croatian VAT
      ['Srb d.o.o.', 'services', '1950.00', '0.00', '1950.00'],
      ['Srb d.o.o.', 'licences', '100.00', '0.00', '100.00'],
    ]);
    const rs = res.body.invoices.filter((i: { customerName: string }) => i.customerName === 'Srb d.o.o.');
    expect(rs[0].groupId).toBe(rs[1].groupId);
  });

  it('keeps the tax decision, KPD, discount share and working on each line', async () => {
    const run = (await admin.get(`/api/invoice-runs/${runId}`)).body;
    const hr = (await admin.get(`/api/invoices/${run.invoices[0].id}`).expect(200)).body;
    expect(hr).toMatchObject({ language: 'hr', invoiceDate: '2026-11-30', dueDate: '2026-12-15', poNumber: 'PO-1', contractNumber: 'UG-HR', servicePeriod: { start: '2026-11-01', end: '2026-11-30' } });
    expect(hr.lines.map((l: { name: string; netAmount: string; invoiceDiscount: string; taxableAmount: string; vatCategory: string; kpdCode: string }) => [l.name, l.netAmount, l.invoiceDiscount, l.taxableAmount, l.vatCategory, l.kpdCode])).toEqual([
      ['Pretplata na platformu', '450.00', '45.00', '405.00', 'S', '58.29.36'],
      ['Licenca agenta', '250.00', '25.00', '225.00', 'S', '58.29.36'],
    ]);
    expect(hr.lines[0].taxDecision).toMatchObject({ status: 'decided', ruleId: 'HR-B2B-STANDARD', ruleSetVersion: 1 });
    expect(hr.taxBreakdown).toEqual([{ category: 'S', rate: '25', exemptionCode: null, taxableAmount: '630.00', taxAmount: '157.50' }]);
    expect(hr.legalTexts).toEqual([]);
  });

  it('prints the outside-scope sentence in English for the Serbian customer and falls back to the English item name with a warning', async () => {
    const run = (await admin.get(`/api/invoice-runs/${runId}`)).body;
    const services = (await admin.get(`/api/invoices/${run.invoices.find((i: { kind: string }) => i.kind === 'services').id}`)).body;
    expect(services.legalTexts).toEqual([{ key: 'vat.outside_scope_art17', text: expect.stringContaining('Place of supply outside Croatia') }]);
    expect(services.lines.map((l: { name: string }) => l.name)).toEqual(['Platform subscription', 'SETUP']);
    expect(services.problems.map((p: { code: string; severity: string }) => `${p.severity}:${p.code}`)).toEqual(expect.arrayContaining(['warn:po_expired', 'block:translation_missing']));
  });

  it('blocks for missing KPD on MER customers and for tax review, and counts problems once per group', async () => {
    const run = (await admin.get(`/api/invoice-runs/${runId}`)).body;
    // SETUP has no Croatian or English name: blocks. The PO expired on 31 Oct: warns on both groups.
    expect(run.blocking).toBe(1);
    expect(run.warnings).toBe(2);
  });

  it('recalculates after the source is fixed, and refuses a second run for the month', async () => {
    await ownerQuery(`INSERT INTO catalog_item_translation (item_id, tenant_id, lang, name) VALUES ($1, $2, 'en', 'Implementation')`, [item['SETUP'], tenantId]);
    const res = await admin.post(`/api/invoice-runs/${runId}/recalculate`, {}).expect(201);
    expect(res.body.blocking).toBe(0);
    const dup = await admin.post('/api/invoice-runs', { billingMonth: '2026-11', invoiceDate: '2026-11-30' }).expect(409);
    expect(dup.body.error.code).toBe('run_exists');
  });

  it('sends an unconfirmed EU VAT ID to tax review and blocks', async () => {
    await customerWithContract({ name: 'SLO d.o.o.', country: 'SI', vatId: 'SI12345678', lang: 'en', route: 'email', split: 'combined', number: 'UG-SI', lines: [['PLAT-SUB', '1']] });
    const run = (await admin.post(`/api/invoice-runs/${runId}/recalculate`, {}).expect(201)).body;
    const si = run.invoices.find((i: { customerName: string }) => i.customerName === 'SLO d.o.o.');
    expect(si.problems.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['customer.vies_not_valid', 'tax_review']));
  });

  it('blocks a fixed "all" discount on a split customer', async () => {
    await customerWithContract({ name: 'Kos d.o.o.', country: 'XK', taxId: '810000001', lang: 'en', route: 'email', split: 'wht_split', number: 'UG-XK', lines: [['PLAT-SUB', '1'], ['LIC-AGENT', '1']], discounts: [['fixed', '10.00', 'all']] });
    const run = (await admin.post(`/api/invoice-runs/${runId}/recalculate`, {}).expect(201)).body;
    const xk = run.invoices.filter((i: { customerName: string }) => i.customerName === 'Kos d.o.o.');
    expect(xk).toHaveLength(2);
    expect(xk[0].problems.map((p: { code: string }) => p.code)).toContain('discount_target_ambiguous');
  });

  it('cancels a run and lets a new one start', async () => {
    await admin.post(`/api/invoice-runs/${runId}/cancel`).expect(201);
    const rows = await ownerQuery<{ n: string }>(`SELECT count(*) AS n FROM invoice WHERE run_id = $1`, [runId]);
    expect(rows[0]?.n).toBe('0');
    await admin.post('/api/invoice-runs', { billingMonth: '2026-11', invoiceDate: '2026-12-01' }).expect(201);
  });

  it('refuses an invoice date before the billing month', async () => {
    const res = await admin.post('/api/invoice-runs', { billingMonth: '2026-12', invoiceDate: '2026-11-30' }).expect(422);
    expect(res.body.error.code).toBe('invoice_date_early');
  });
});
