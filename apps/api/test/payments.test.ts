import { LAUNCH_RULES } from '@erp/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MerMockClient } from '../src/delivery/mer/mer-mock.client.js';
import { MER_CLIENT } from '../src/delivery/mer/mer.service.js';
import { OutboxWorker } from '../src/delivery/outbox/outbox.worker.js';
import { customerWithContract, seedItem, type BillingFixture } from './helpers/billing.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let operator: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let treasury: Awaited<ReturnType<typeof signIn>>;
let mer: MerMockClient;
let worker: OutboxWorker;
const fx: BillingFixture = { tenantId: '', bankAccountId: '', item: {} };
const inv: Record<string, string> = {};

beforeAll(async () => {
  await resetDatabase();
  fx.tenantId = (await seedTenant()).tenantId;
  t = await createTestApp(fx.tenantId);
  mer = t.app.get(MER_CLIENT);
  worker = t.app.get(OutboxWorker);
  operator = await signIn(t.app, 'operator@example.hr', ['billing_operator', 'billing_admin']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver', 'org_owner']);
  treasury = await signIn(t.app, 'tax@example.hr', ['tax_manager', 'treasury']);
  const bank = await treasury.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR3523400091100123450', label: 'PBZ', reason: 'setup' }).expect(201);
  await finance.post(`/api/approvals/${bank.body.id}/approve`, {}).expect(201);
  fx.bankAccountId = (await finance.get('/api/bank-accounts')).body[0].id;
  await ownerQuery(`INSERT INTO tax_rule_set (tenant_id, version, valid_from, rules, note) VALUES ($1, 1, '2026-01-01', $2, 'test')`, [fx.tenantId, JSON.stringify(LAUNCH_RULES)]);
  await seedItem(fx, 'PLAT-SUB', 'recurring', 'service', '400.00', 'month', { hr: 'Pretplata', en: 'Subscription' }, '58.29.36');
  await customerWithContract(fx, { name: 'Alfa d.o.o.', country: 'HR', oib: '12345678903', vatId: 'HR12345678903', lang: 'hr', route: 'mer', split: 'combined', number: 'UG-A', lines: [['PLAT-SUB', '1']] });
  await customerWithContract(fx, { name: 'Beta d.o.o.', country: 'RS', taxId: '100000001', lang: 'en', route: 'email', split: 'combined', number: 'UG-B', lines: [['PLAT-SUB', '1']] });
  for (const [month, date] of [['2026-10', '2026-10-31'], ['2026-11', '2026-11-30']] as const) {
    const runId = (await operator.post('/api/invoice-runs', { billingMonth: month, invoiceDate: date }).expect(201)).body.id;
    const req = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: month }).expect(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    for (const i of (await operator.get(`/api/invoice-runs/${runId}`)).body.invoices) inv[`${i.customerName.split(' ')[0]}-${month}`] = i.id;
  }
  await worker.runOnce(); // route, send to MER
  await ownerQuery(`UPDATE outbox SET available_at = now() WHERE topic = 'mer.status' AND processed_at IS NULL`);
  await worker.runOnce(); // MER status: delivered
});

afterAll(async () => {
  await t?.close();
});

const balance = async (id: string) => (await operator.get(`/api/invoices/${id}/settlement`).expect(200)).body.balance;
async function pay(customerId: string | null, amount: string, reference: string | null, receivedOn = '2026-12-01') {
  return (await treasury.post('/api/payments', { customerId, receivedOn: receivedOn, amount, sellerBankAccountId: fx.bankAccountId, reference, payerName: 'Payer' }).expect(201)).body.id as string;
}
const customerOf = async (invoiceId: string) => (await operator.get(`/api/invoices/${invoiceId}`).expect(200)).body.customerId as string;

describe('receivables and overdue list', () => {
  it('shows open amounts, overdue days and aging buckets as of a date', async () => {
    const r = (await operator.get('/api/receivables?asOf=2026-12-07').expect(200)).body;
    const eur = r.currencies.find((c: { currency: string }) => c.currency === 'EUR');
    // Alfa 400 + 25 % VAT = 500 per month; Beta (RS, outside scope) 400 per month.
    expect(eur).toMatchObject({ open: '1800.00', invoices: 4, overdue: '900.00', overdueInvoices: 2, dueNext7: '0.00', dueNext30: '900.00' });
    expect(eur.buckets).toMatchObject({ not_due: '900.00', d1_30: '900.00' });
    const oct = r.invoices.find((i: { invoiceId: string }) => i.invoiceId === inv['Alfa-2026-10']);
    expect(oct).toMatchObject({ dueDate: '2026-11-15', daysPastDue: 22, bucket: 'd1_30', delivery: 'delivered' });
    // As of an earlier date nothing was overdue yet.
    const early = (await operator.get('/api/receivables?asOf=2026-11-10').expect(200)).body;
    expect(early.currencies[0]).toMatchObject({ overdue: '0.00', invoices: 2 });
  });
});

describe('payments', () => {
  let alfaPayment = '';

  it('suggests the invoice whose payment reference matches, then allocates part of it', async () => {
    const oct = (await operator.get(`/api/invoices/${inv['Alfa-2026-10']}`).expect(200)).body;
    const ref = `${oct.paymentReference.model}${oct.paymentReference.reference}`.replace(' ', ''); // as a bank might print it
    alfaPayment = await pay(null, '700.00', ref);
    const s = (await operator.get(`/api/payments/${alfaPayment}/suggestions`).expect(200)).body;
    expect(s.invoices[0]).toMatchObject({ invoiceId: inv['Alfa-2026-10'], matchedByReference: true, open: '500.00' });
    expect(s.unapplied).toBe('700.00');

    await treasury.post(`/api/payments/${alfaPayment}/allocations`, { allocations: [{ invoiceId: inv['Alfa-2026-10'], amount: '500.00' }, { invoiceId: inv['Alfa-2026-11'], amount: '150.00' }] }).expect(201);
    expect(await balance(inv['Alfa-2026-10']!)).toMatchObject({ open: '0.00', settled: '500.00' });
    expect(await balance(inv['Alfa-2026-11']!)).toMatchObject({ open: '350.00' });
    const p = (await operator.get(`/api/payments/${alfaPayment}`).expect(200)).body;
    expect(p).toMatchObject({ customerName: 'Alfa d.o.o.', allocated: '650.00', unapplied: '50.00' });
  });

  it('reports each allocation to the Tax Administration through MER (markPaid)', async () => {
    await worker.runOnce();
    expect(mer.payments).toEqual(expect.arrayContaining([expect.objectContaining({ paymentDate: '2026-12-01', paymentAmount: 500, paymentMethod: 'T' }), expect.objectContaining({ paymentAmount: 150 })]));
    const s = (await operator.get(`/api/invoices/${inv['Alfa-2026-10']}/settlement`).expect(200)).body;
    expect(s.allocations[0]).toMatchObject({ kind: 'payment', merReport: 'reported' });
  });

  it('refuses overpaying an invoice, spending cash twice and paying another customer', async () => {
    const over = await treasury.post(`/api/payments/${alfaPayment}/allocations`, { allocations: [{ invoiceId: inv['Alfa-2026-11'], amount: '360.00' }] }).expect(422);
    expect(over.body.error.code).toBe('over_allocation');
    const twice = await treasury.post(`/api/payments/${alfaPayment}/allocations`, { allocations: [{ invoiceId: inv['Alfa-2026-11'], amount: '60.00' }] }).expect(422);
    expect(twice.body.error.code).toBe('payment_exhausted');
    const other = await treasury.post(`/api/payments/${alfaPayment}/allocations`, { allocations: [{ invoiceId: inv['Beta-2026-10'], amount: '10.00' }] }).expect(409);
    expect(other.body.error.code).toBe('customer_mismatch');
    // Billing operators read payments but do not allocate them.
    const clerk = await signIn(t.app, 'clerk@example.hr', ['billing_operator']);
    await clerk.post(`/api/payments/${alfaPayment}/allocations`, { allocations: [{ invoiceId: inv['Alfa-2026-11'], amount: '1.00' }] }).expect(403);
  });

  it('reverses a wrong allocation; one already reported to MER is flagged', async () => {
    const s = (await operator.get(`/api/invoices/${inv['Alfa-2026-11']}/settlement`).expect(200)).body;
    const res = await treasury.post(`/api/allocations/${s.allocations[0].id}/reverse`, { reason: 'Belonged to October' }).expect(201);
    expect(res.body.reportedToMer).toBe(true);
    expect(await balance(inv['Alfa-2026-11']!)).toMatchObject({ open: '500.00' });
    const after = (await operator.get(`/api/invoices/${inv['Alfa-2026-11']}/settlement`).expect(200)).body.allocations[0];
    expect(after.merError).toContain('reversed after it was reported');
  });

  it('counts a credit note against the invoice it corrects', async () => {
    const lineId = (await operator.get(`/api/invoices/${inv['Alfa-2026-11']}/corrections`).expect(200)).body.lines[0].lineId;
    const req = await operator.post(`/api/invoices/${inv['Alfa-2026-11']}/corrections`, { action: 'credit_note', lines: [{ lineId, amount: '100.00' }], reason: 'Outage credit' }).expect(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    expect(await balance(inv['Alfa-2026-11']!)).toMatchObject({ corrected: '-125.00', open: '375.00' });
  });

  it('voids a payment only after its allocations are reversed; what was received never changes', async () => {
    const res = await treasury.post(`/api/payments/${alfaPayment}/void`, { reason: 'Entered twice' }).expect(409);
    expect(res.body.error.code).toBe('has_allocations');
    await expect(ownerQuery(`UPDATE payment SET amount = 1 WHERE id = $1`, [alfaPayment])).rejects.toThrow(/cannot be changed/);
    const stray = await pay(await customerOf(inv['Alfa-2026-10']!), '10.00', null);
    await treasury.post(`/api/payments/${stray}/void`, { reason: 'Entered by mistake' }).expect(201);
    expect((await operator.get(`/api/payments/${stray}`).expect(200)).body).toMatchObject({ unapplied: '0.00', voidReason: 'Entered by mistake' });
  });
});

describe('WHT gross-up claims', () => {
  it('keeps a short payment open as a claim, which a later payment settles', async () => {
    const beta = await customerOf(inv['Beta-2026-10']!);
    const p = await pay(beta, '360.00', null); // 10 % withheld from 400
    await treasury.post(`/api/payments/${p}/allocations`, { allocations: [{ invoiceId: inv['Beta-2026-10'], amount: '360.00' }] }).expect(201);
    await treasury.post(`/api/invoices/${inv['Beta-2026-10']}/wht-claims`, { amount: '40.00', note: 'Customer withheld 10 % WHT' }).expect(201);
    const b = await balance(inv['Beta-2026-10']!);
    expect(b).toMatchObject({ open: '40.00', whtClaim: { amount: '40.00', status: 'claimed' } });
    const r = (await operator.get('/api/receivables?asOf=2026-12-07').expect(200)).body;
    expect(r.currencies[0].whtClaims).toBe('40.00');

    const rest = await pay(beta, '40.00', null, '2026-12-05');
    await treasury.post(`/api/payments/${rest}/allocations`, { allocations: [{ invoiceId: inv['Beta-2026-10'], amount: '40.00' }] }).expect(201);
    const claims = (await operator.get('/api/wht-claims').expect(200)).body;
    expect(claims[0]).toMatchObject({ number: expect.any(String), status: 'paid' });
  });

  it('writes a claim off only with a second person’s approval', async () => {
    const beta = await customerOf(inv['Beta-2026-11']!);
    const p = await pay(beta, '360.00', null);
    await treasury.post(`/api/payments/${p}/allocations`, { allocations: [{ invoiceId: inv['Beta-2026-11'], amount: '360.00' }] }).expect(201);
    const claim = (await treasury.post(`/api/invoices/${inv['Beta-2026-11']}/wht-claims`, { amount: '40.00' }).expect(201)).body;
    await treasury.post(`/api/wht-claims/${claim.id}/dispute`, { disputed: true, note: 'Customer says the contract has no gross-up' }).expect(201);
    const req = await operator.post(`/api/invoices/${inv['Beta-2026-11']}/write-off-requests`, { amount: '40.00', whtClaimId: claim.id, reason: 'Commercial decision: keep the customer' }).expect(201);
    expect(await balance(inv['Beta-2026-11']!)).toMatchObject({ open: '40.00' });
    await operator.post(`/api/approvals/${req.body.id}/approve`, {}).expect(403);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    expect(await balance(inv['Beta-2026-11']!)).toMatchObject({ open: '0.00', whtClaim: null });
    const s = (await operator.get(`/api/invoices/${inv['Beta-2026-11']}/settlement`).expect(200)).body;
    expect(s.allocations.at(-1)).toMatchObject({ kind: 'write_off', amount: '40.00', reason: 'Commercial decision: keep the customer' });
    expect((await operator.get('/api/wht-claims?status=written_off').expect(200)).body).toHaveLength(1);
  });
});
