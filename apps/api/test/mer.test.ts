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
let mer: MerMockClient;
let worker: OutboxWorker;
const fx: BillingFixture = { tenantId: '', bankAccountId: '', item: {} };

beforeAll(async () => {
  await resetDatabase();
  const tenant = await seedTenant();
  fx.tenantId = tenant.tenantId;
  t = await createTestApp(fx.tenantId);
  mer = t.app.get(MER_CLIENT);
  worker = t.app.get(OutboxWorker);
  operator = await signIn(t.app, 'operator@example.hr', ['billing_operator', 'billing_admin']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver', 'org_owner']);
  const taxManager = await signIn(t.app, 'tax@example.hr', ['tax_manager', 'treasury']);

  const bank = await taxManager.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR3523400091100123450', label: 'PBZ', reason: 'setup' }).expect(201);
  await finance.post(`/api/approvals/${bank.body.id}/approve`, {}).expect(201);
  fx.bankAccountId = (await finance.get('/api/bank-accounts')).body[0].id;
  await ownerQuery(`INSERT INTO tax_rule_set (tenant_id, version, valid_from, rules, note) VALUES ($1, 1, '2026-01-01', $2, 'test')`, [fx.tenantId, JSON.stringify(LAUNCH_RULES)]);
  await seedItem(fx, 'PLAT-SUB', 'recurring', 'service', '450.00', 'month', { hr: 'Pretplata', en: 'Subscription' }, '58.29.36');
  await customerWithContract(fx, { name: 'Alfa d.o.o.', country: 'HR', oib: '12345678903', vatId: 'HR12345678903', lang: 'hr', route: 'mer', split: 'combined', number: 'UG-A', lines: [['PLAT-SUB', '1']] });
  await customerWithContract(fx, { name: 'Beta d.o.o.', country: 'RS', taxId: '100000001', lang: 'en', route: 'email', split: 'combined', number: 'UG-B', lines: [['PLAT-SUB', '1']] });
});

afterAll(async () => {
  await t?.close();
});

/** Creates, approves and issues the run for a month; returns the Alfa invoice id. */
async function issue(month: string, invoiceDate: string): Promise<string> {
  const runId = (await operator.post('/api/invoice-runs', { billingMonth: month, invoiceDate }).expect(201)).body.id;
  const req = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: month }).expect(201);
  await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
  const run = (await operator.get(`/api/invoice-runs/${runId}`)).body;
  return run.invoices.find((i: { customerName: string }) => i.customerName === 'Alfa d.o.o.').id;
}

const merDoc = async (invoiceId: string) => (await operator.get(`/api/invoices/${invoiceId}/delivery`).expect(200)).body;
const makeDue = (topic: string) => ownerQuery(`UPDATE outbox SET available_at = now() WHERE topic = $1 AND processed_at IS NULL`, [topic]);

describe('sending issued invoices through MER (mock)', () => {
  let nov = '';

  it('routes each issued invoice by the customer delivery route and sends the Croatian one', async () => {
    nov = await issue('2026-11', '2026-11-30');
    await worker.runOnce();
    const d = await merDoc(nov);
    expect(d.mer).toMatchObject({ state: 'sent', merStatus: 'Sent' });
    expect(d.mer.electronicId).toMatch(/^\d+$/);
    expect(d.calls.map((c: { operation: string }) => c.operation)).toEqual(['send']);
    // The foreign customer goes to email (email module), not to MER.
    const done = (await operator.get('/api/delivery/outbox?state=done').expect(200)).body.map((j: { topic: string }) => j.topic);
    expect(done).toEqual(expect.arrayContaining(['email.send', 'mer.send']));
    const pending = (await operator.get('/api/delivery/outbox?state=pending').expect(200)).body.map((j: { topic: string }) => j.topic);
    expect(pending).toEqual(['mer.status']);
    expect(mer.documents()).toHaveLength(1);
    // The XML sent is the stored e-invoice.
    const [doc] = await ownerQuery(`SELECT ubl_sha256 FROM mer_document WHERE invoice_id = $1`, [nov]);
    const [artifact] = await ownerQuery(`SELECT sha256 FROM document_artifact WHERE invoice_id = $1 AND kind = 'ubl'`, [nov]);
    expect(doc?.ubl_sha256).toBe(artifact?.sha256);
  });

  it('follows the status until delivered and fiscalized, then stops asking', async () => {
    await makeDue('mer.status');
    await worker.runOnce();
    const d = await merDoc(nov);
    expect(d.mer).toMatchObject({ state: 'delivered', merStatus: 'Delivered', fiscalization: 'successful' });
    const [{ n }] = (await ownerQuery(`SELECT count(*)::int AS n FROM outbox WHERE topic = 'mer.status' AND processed_at IS NULL`)) as [{ n: number }];
    expect(n).toBe(0);
  });

  it('never sends an accepted invoice again', async () => {
    const res = await operator.post(`/api/delivery/mer/${nov}/resend`, { reason: 'again' }).expect(409);
    expect(res.body.error.code).toBe('mer_already_accepted');
  });

  it('retries after an outage, and adopts a send that reached MER before we could record it', async () => {
    const dec = await issue('2026-12', '2026-12-31');
    mer.failNext('unavailable');
    await worker.runOnce();
    expect((await merDoc(dec)).mer.state).toBe('sending');
    const [job] = await ownerQuery(`SELECT attempts, last_error, available_at > now() AS later FROM outbox WHERE topic = 'mer.send' AND aggregate_id = $1`, [dec]);
    expect(job).toMatchObject({ attempts: 1, later: true });
    expect(job?.last_error).toContain('simulated outage');

    // Pretend our previous attempt did reach MER (the process died before recording it).
    const [ubl] = await ownerQuery<{ bytes: Buffer }>(`SELECT bytes FROM document_artifact WHERE invoice_id = $1 AND kind = 'ubl'`, [dec]);
    await mer.send(ubl!.bytes.toString('utf8'));
    await makeDue('mer.send');
    await worker.runOnce();
    const d = await merDoc(dec);
    expect(d.mer.state).toBe('sent');
    // The failed send, then the search that found our earlier send; no second send.
    expect(d.calls.map((c: { operation: string; ok: boolean }) => [c.operation, c.ok])).toEqual([
      ['send', false],
      ['queryOutbox', true],
    ]);
    // Still exactly one document with that number at MER.
    const number = (await operator.get(`/api/invoices/${dec}`)).body.number;
    expect(mer.documents().filter((x) => x.DocumentNr === number)).toHaveLength(1);
  });

  it('records a refused send, and lets a person send it again', async () => {
    const jan = await issue('2027-01', '2027-01-31');
    mer.failNext('rejected');
    await worker.runOnce();
    const failed = await merDoc(jan);
    expect(failed.mer).toMatchObject({ state: 'failed', electronicId: null });
    expect(failed.mer.lastError).toContain('simulated refusal');
    await operator.post(`/api/delivery/mer/${jan}/resend`, { reason: 'MER fixed our account' }).expect(201);
    await worker.runOnce();
    expect((await merDoc(jan)).mer.state).toBe('sent');
  });
});

describe('blocked documents and parked jobs', () => {
  it('blocks an invoice that cannot be a Croatian e-invoice, without calling MER', async () => {
    // A foreign customer set to the MER route by mistake: no OIB, and outside the e-invoice duty.
    await customerWithContract(fx, { name: 'Gama d.o.o.', country: 'SI', vatId: 'SI12345678', lang: 'en', route: 'mer', split: 'combined', vies: 'valid', number: 'UG-G', lines: [['PLAT-SUB', '1']] });
    const runId = (await operator.post('/api/invoice-runs', { billingMonth: '2027-02', invoiceDate: '2027-02-28' }).expect(201)).body.id;
    const req = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: 'feb' }).expect(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const gama = (await operator.get(`/api/invoice-runs/${runId}`)).body.invoices.find((i: { customerName: string }) => i.customerName === 'Gama d.o.o.').id;
    const before = mer.documents().length;
    await worker.runOnce();
    const d = await merDoc(gama);
    expect(d.mer.state).toBe('blocked');
    expect(d.mer.problems.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['buyer_oib', 'buyer_not_hr']));
    expect(d.calls).toEqual([]);
    // Alfa's February invoice went out as usual.
    expect(mer.documents()).toHaveLength(before + 1);
  });

  it('parks a job that cannot succeed and lets an admin retry it', async () => {
    await ownerQuery(`INSERT INTO outbox (tenant_id, topic, aggregate_type, aggregate_id) VALUES ($1, 'invoice.issued', 'invoice', gen_random_uuid())`, [fx.tenantId]);
    await worker.runOnce();
    const dead = (await operator.get('/api/delivery/outbox?state=dead').expect(200)).body;
    expect(dead).toHaveLength(1);
    expect(dead[0].lastError).toContain('is not issued');
    await finance.post(`/api/delivery/outbox/${dead[0].id}/retry`, {}).expect(201);
    expect((await operator.get('/api/delivery/outbox?state=dead')).body).toHaveLength(0);
  });
});

describe('reconciliation with MER', () => {
  it('lists documents MER has that the ERP did not send', async () => {
    mer.addForeignDocument('999-1-1', new Date());
    expect((await operator.post('/api/delivery/mer/reconcile', {}).expect(201)).body).toEqual({ queued: true });
    await worker.runOnce();
    const [r] = (await operator.get('/api/delivery/mer/reconciliations').expect(200)).body;
    expect(r.unknown).toEqual([expect.objectContaining({ documentNr: '999-1-1' })]);
    expect(r.matched).toBe(4);
    expect(r.missing).toEqual([]);
    // A manual run does not start a second hourly chain.
    const [{ n }] = (await ownerQuery(`SELECT count(*)::int AS n FROM outbox WHERE topic = 'mer.reconcile' AND processed_at IS NULL`)) as [{ n: number }];
    expect(n).toBe(0);
  });

  it('keeps a log of every MER call without credentials', async () => {
    const calls = await ownerQuery<{ request: unknown }>(`SELECT request FROM provider_call`);
    expect(calls.length).toBeGreaterThan(4);
    expect(JSON.stringify(calls)).not.toMatch(/Password|Username/);
  });
});
