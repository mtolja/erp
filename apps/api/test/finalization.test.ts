import { LAUNCH_RULES } from '@erp/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApprovalsService } from '../src/approvals/approvals.service.js';
import type { AuditService } from '../src/audit/audit.service.js';
import { canonicalJson, snapshotHash } from '../src/invoice-runs/snapshot.js';
import { NumberingService } from '../src/numbering/numbering.service.js';
import { customerWithContract, seedItem, type BillingFixture } from './helpers/billing.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { appDatabase, ownerQuery, resetDatabase, seedTenant, userActor } from './helpers/db.js';

let t: TestApp;
let operator: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let taxManager: Awaited<ReturnType<typeof signIn>>;
const fx: BillingFixture = { tenantId: '', bankAccountId: '', item: {} };

beforeAll(async () => {
  await resetDatabase();
  const tenant = await seedTenant();
  fx.tenantId = tenant.tenantId;
  t = await createTestApp(fx.tenantId);
  operator = await signIn(t.app, 'operator@example.hr', ['billing_operator', 'billing_admin']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver', 'org_owner']);
  taxManager = await signIn(t.app, 'tax@example.hr', ['tax_manager', 'treasury']);

  const bank = await taxManager.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR3523400091100123450', label: 'PBZ', reason: 'setup' }).expect(201);
  await finance.post(`/api/approvals/${bank.body.id}/approve`, {}).expect(201);
  fx.bankAccountId = (await finance.get('/api/bank-accounts')).body[0].id;
  await ownerQuery(`INSERT INTO tax_rule_set (tenant_id, version, valid_from, rules, note) VALUES ($1, 1, '2026-01-01', $2, 'test')`, [fx.tenantId, JSON.stringify(LAUNCH_RULES)]);
  await seedItem(fx, 'PLAT-SUB', 'recurring', 'service', '450.00', 'month', { hr: 'Pretplata', en: 'Subscription' }, '58.29.36');
  await seedItem(fx, 'LIC-AGENT', 'recurring', 'licence', '25.00', 'month', { hr: 'Licenca', en: 'Licence' }, '58.29.36');
  await seedItem(fx, 'SETUP', 'one_time', 'service', '1500.00', null, { hr: 'Implementacija', en: 'Implementation' }, '62.20.20');
  await customerWithContract(fx, { name: 'Alfa d.o.o.', country: 'HR', oib: '12345678903', vatId: 'HR12345678903', lang: 'hr', route: 'mer', split: 'combined', number: 'UG-A', lines: [['PLAT-SUB', '1']], charges: [['SETUP', '2026-11-05']] });
  await customerWithContract(fx, { name: 'Beta d.o.o.', country: 'RS', taxId: '100000001', lang: 'en', route: 'email', split: 'wht_split', number: 'UG-B', lines: [['PLAT-SUB', '1'], ['LIC-AGENT', '2']] });
});

afterAll(async () => {
  await t?.close();
});

describe('finalizing an invoice run', () => {
  let runId: string;
  let approvalId: string;

  it('sends a clean run for approval and locks it', async () => {
    runId = (await operator.post('/api/invoice-runs', { billingMonth: '2026-11', invoiceDate: '2026-11-30' }).expect(201)).body.id;
    const req = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: 'November billing' }).expect(201);
    approvalId = req.body.id;
    expect(req.body.payload).toMatchObject({ invoices: 3, totals: { EUR: '2937.50' } });
    expect((await operator.get(`/api/invoice-runs/${runId}`)).body.status).toBe('pending_approval');
    expect((await operator.post(`/api/invoice-runs/${runId}/recalculate`, {}).expect(409)).body.error.code).toBe('run_locked');
  });

  it('unlocks the run when the approver rejects', async () => {
    await finance.post(`/api/approvals/${approvalId}/reject`, { note: 'check the setup fee' }).expect(201);
    expect((await operator.get(`/api/invoice-runs/${runId}`)).body.status).toBe('calculated');
  });

  it('refuses a stale preview after a source change, until recalculated', async () => {
    // A recorded change to a customer after calculation makes the preview stale.
    const customers = (await operator.get('/api/customers')).body;
    await operator.patch(`/api/customers/${customers[0].id}`, { notes: 'changed after calculation' }).expect(200);
    const stale = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: 'again' }).expect(409);
    expect(stale.body.error.code).toBe('run_stale');
    await operator.post(`/api/invoice-runs/${runId}/recalculate`, {}).expect(201);
    const again = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: 'again' });
    expect(again.body.error).toBeUndefined();
    approvalId = again.body.id;
  });

  it('does not let the requester approve their own run', async () => {
    const self = await operator.post(`/api/approvals/${approvalId}/approve`, {});
    expect(self.status).toBe(403);
  });

  it('issues every invoice with consecutive numbers 1-1-1, 2-1-1, 3-1-1 and HR00 references', async () => {
    await finance.post(`/api/approvals/${approvalId}/approve`, {}).expect(201);
    const run = (await operator.get(`/api/invoice-runs/${runId}`)).body;
    expect(run.status).toBe('finalized');
    const issued = (await operator.get('/api/invoices').expect(200)).body;
    const byNumber = issued.map((i: { number: string; customerName: string; kind: string; paymentReference: string }) => [i.number, i.customerName, i.kind, i.paymentReference]).sort();
    expect(byNumber).toEqual([
      ['1-1-1', 'Alfa d.o.o.', 'combined', 'HR00 26-11-1'],
      // A split group gets consecutive numbers: services first, then licences.
      ['2-1-1', 'Beta d.o.o.', 'services', 'HR00 26-11-2'],
      ['3-1-1', 'Beta d.o.o.', 'licences', 'HR00 26-11-3'],
    ]);
  });

  it('freezes a snapshot whose hash matches, and the database refuses any change', async () => {
    const [row] = await ownerQuery<{ id: string; snapshot: Record<string, unknown>; snapshot_hash: string }>(`SELECT id, snapshot, snapshot_hash FROM invoice WHERE number = '1-1-1'`);
    expect(snapshotHash(row!.snapshot)).toBe(row!.snapshot_hash);
    expect(row!.snapshot).toMatchObject({
      number: '1-1-1',
      paymentReference: { model: 'HR00', reference: '26-11-1' },
      seller: { oib: expect.any(String) },
      sellerBankAccount: { bank: 'PBZ', iban: 'HR3523400091100123450', bic: 'PBZGHR2X' },
      buyer: { legalName: 'Alfa d.o.o.', oib: '12345678903' },
      approval: { approvalId },
    });
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    await expect(ownerQuery(`UPDATE invoice SET grand_total = 1 WHERE id = $1`, [row!.id])).rejects.toThrow(/cannot be changed/);
    await expect(ownerQuery(`DELETE FROM invoice WHERE id = $1`, [row!.id])).rejects.toThrow(/cannot be deleted/);
    await expect(ownerQuery(`UPDATE invoice_line SET net_amount = 1 WHERE invoice_id = $1`, [row!.id])).rejects.toThrow(/cannot change/);
  });

  it('marks billed periods and charges, and queues each invoice for delivery', async () => {
    const lines = await ownerQuery<{ billed_through: string }>(`SELECT billed_through FROM contract_line`);
    expect(lines.every((l) => l.billed_through === '2026-11-30')).toBe(true);
    const charges = await ownerQuery<{ invoiced_at: Date | null }>(`SELECT invoiced_at FROM one_time_charge`);
    expect(charges[0]!.invoiced_at).not.toBeNull();
    const outbox = await ownerQuery<{ topic: string }>(`SELECT topic FROM outbox`);
    expect(outbox.map((o) => o.topic)).toEqual(['invoice.issued', 'invoice.issued', 'invoice.issued']);
  });

  it('continues the sequence in the next run and never bills the same period twice', async () => {
    const dec = (await operator.post('/api/invoice-runs', { billingMonth: '2026-12', invoiceDate: '2026-12-31' }).expect(201)).body;
    // December: recurring lines again, but no setup fee (already invoiced).
    expect(dec.invoices.map((i: { lineNetTotal: string }) => i.lineNetTotal)).toEqual(['450.00', '450.00', '50.00']);
    const nov = (await operator.post(`/api/invoice-runs/${runId}/recalculate`, {}).expect(409)).body;
    expect(nov.error.code).toBe('run_locked');
    const req = await operator.post(`/api/invoice-runs/${dec.id}/approval-requests`, { reason: 'December' }).expect(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const numbers = (await operator.get('/api/invoices')).body.map((i: { number: string }) => i.number);
    expect(numbers.slice(0, 3).sort()).toEqual(['4-1-1', '5-1-1', '6-1-1']);
  });

  it('restarts numbering at 1 in a new year', async () => {
    const jan = (await operator.post('/api/invoice-runs', { billingMonth: '2027-01', invoiceDate: '2027-01-31' }).expect(201)).body;
    const req = await operator.post(`/api/invoice-runs/${jan.id}/approval-requests`, { reason: 'January' }).expect(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const jan27 = (await operator.get('/api/invoices')).body.filter((i: { invoiceDate: string }) => i.invoiceDate === '2027-01-31');
    expect(jan27.map((i: { number: string; paymentReference: string }) => `${i.number} ${i.paymentReference}`).sort()).toEqual(['1-1-1 HR00 27-01-1', '2-1-1 HR00 27-01-2', '3-1-1 HR00 27-01-3']);
  });
});

describe('numbering format changes', () => {
  it('validates the format and needs the tax-compliance owner to approve', async () => {
    const bad = await operator.post('/api/settings/numbering/requests', { validFrom: '2027-03-01', numberFormat: 'INV-{seq}', premises: '1', device: '1', referenceFormat: '{yy}-{mm}-{seq}', reason: 'new format' }).expect(422);
    expect(bad.body.error.code).toBe('invalid_numbering');
    const early = await operator.post('/api/settings/numbering/requests', { validFrom: '2027-01-15', numberFormat: '{seq}-{premises}-{device}', premises: '2', device: '1', referenceFormat: '{yy}-{mm}-{seq}', reason: 'new premises' }).expect(422);
    expect(early.body.error.code).toBe('already_issued');

    const req = await operator.post('/api/settings/numbering/requests', { validFrom: '2027-02-01', numberFormat: '{seq}-{premises}-{device}', premises: 'ZG2', device: '3', referenceFormat: '{yyyy}-{mm}-{seq}', reason: 'second office' }).expect(201);
    await taxManager.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const cfg = (await operator.get('/api/settings/numbering')).body;
    expect(cfg.versions[0]).toMatchObject({ validFrom: '2027-02-01', premises: 'ZG2' });
  });

  it('uses the new format from its date while the yearly sequence continues', async () => {
    const feb = (await operator.post('/api/invoice-runs', { billingMonth: '2027-02', invoiceDate: '2027-02-28' }).expect(201)).body;
    const req = await operator.post(`/api/invoice-runs/${feb.id}/approval-requests`, { reason: 'February' }).expect(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const f = (await operator.get('/api/invoices')).body.filter((i: { invoiceDate: string }) => i.invoiceDate === '2027-02-28');
    expect(f.map((i: { number: string; paymentReference: string }) => `${i.number} ${i.paymentReference}`).sort()).toEqual(['4-ZG2-3 HR00 2027-02-4', '5-ZG2-3 HR00 2027-02-5', '6-ZG2-3 HR00 2027-02-6']);
  });
});

describe('gap-free number allocation', () => {
  // The numbering service on its own, outside HTTP, to race two transactions against each other.
  const numbering = new NumberingService({ register: () => undefined } as unknown as ApprovalsService, { record: async () => undefined } as unknown as AuditService);
  const actor = userActor('00000000-0000-0000-0000-000000000000', ['org_owner']);

  it('gives parallel transactions consecutive numbers and gives a rolled-back number back', async () => {
    const db = appDatabase();
    try {
      const take = () => db.withTenant(fx.tenantId, actor, () => numbering.allocate('2030-05-10'));
      const parallel = await Promise.all([take(), take(), take(), take()]);
      expect(parallel.map((n) => n.seq).sort()).toEqual([1, 2, 3, 4]);

      // A finalization that fails after taking a number rolls back, and the number is reused.
      await expect(
        db.withTenant(fx.tenantId, actor, async () => {
          await numbering.allocate('2030-05-10');
          throw new Error('MER validation failed');
        }),
      ).rejects.toThrow('MER validation failed');
      expect((await take()).seq).toBe(5);
    } finally {
      await db.close();
    }
  });
});
