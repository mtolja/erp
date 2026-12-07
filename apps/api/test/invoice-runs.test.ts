import { LAUNCH_RULES } from '@erp/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { customerWithContract, seedItem, type BillingFixture } from './helpers/billing.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let tenantId: string;
let admin: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
const fx: BillingFixture = { tenantId: '', bankAccountId: '', item: {} };
const item = fx.item;

beforeAll(async () => {
  await resetDatabase();
  const tenant = await seedTenant();
  tenantId = tenant.tenantId;
  fx.tenantId = tenantId;
  t = await createTestApp(tenantId);
  admin = await signIn(t.app, 'admin@example.hr', ['billing_admin']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver', 'org_owner']);

  // Our PBZ account, approved through the normal flow (also gives us an approval id for seeded contracts).
  const bank = await finance.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR3523400091100123450', label: 'PBZ', reason: 'setup' }).expect(201);
  const cfo = await signIn(t.app, 'cfo@example.hr', ['finance_approver']);
  await cfo.post(`/api/approvals/${bank.body.id}/approve`, {}).expect(201);
  fx.bankAccountId = (await admin.get('/api/bank-accounts')).body[0].id;
  await ownerQuery(`INSERT INTO tax_rule_set (tenant_id, version, valid_from, rules, note) VALUES ($1, 1, '2026-01-01', $2, 'test')`, [tenantId, JSON.stringify(LAUNCH_RULES)]);

  await seedItem(fx, 'PLAT-SUB', 'recurring', 'service', '450.00', 'month', { hr: 'Pretplata na platformu', en: 'Platform subscription' }, '58.29.36');
  await seedItem(fx, 'LIC-AGENT', 'recurring', 'licence', '25.00', 'month', { hr: 'Licenca agenta', en: 'Agent licence' }, '58.29.36');
  await seedItem(fx, 'SETUP', 'one_time', 'service', '1500.00', null, { hr: 'Implementacija' }, null);
});

afterAll(async () => {
  await t?.close();
});

describe('invoice run preview', () => {
  let runId: string;

  it('builds one invoice for a Croatian customer and a WHT split for a Serbian one', async () => {
    await customerWithContract(fx, { name: 'Kupac d.o.o.', country: 'HR', oib: '12345678903', vatId: 'HR12345678903', lang: 'hr', route: 'mer', split: 'combined', number: 'UG-HR', lines: [['PLAT-SUB', '1'], ['LIC-AGENT', '10']], discounts: [['fixed', '70.00', 'all']] });
    await customerWithContract(fx, { name: 'Srb d.o.o.', country: 'RS', taxId: '100000001', lang: 'en', route: 'email', split: 'wht_split', number: 'UG-RS', lines: [['PLAT-SUB', '1'], ['LIC-AGENT', '4']], charges: [['SETUP', '2026-11-10']] });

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
    await customerWithContract(fx, { name: 'SLO d.o.o.', country: 'SI', vatId: 'SI12345678', lang: 'en', route: 'email', split: 'combined', number: 'UG-SI', lines: [['PLAT-SUB', '1']] });
    const run = (await admin.post(`/api/invoice-runs/${runId}/recalculate`, {}).expect(201)).body;
    const si = run.invoices.find((i: { customerName: string }) => i.customerName === 'SLO d.o.o.');
    expect(si.problems.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['customer.vies_not_valid', 'tax_review']));
  });

  it('blocks a fixed "all" discount on a split customer', async () => {
    await customerWithContract(fx, { name: 'Kos d.o.o.', country: 'XK', taxId: '810000001', lang: 'en', route: 'email', split: 'wht_split', number: 'UG-XK', lines: [['PLAT-SUB', '1'], ['LIC-AGENT', '1']], discounts: [['fixed', '10.00', 'all']] });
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
