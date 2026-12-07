import { LAUNCH_RULES } from '@erp/domain';
import { strFromU8, unzipSync } from 'fflate';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LogMailTransport, MAIL_TRANSPORT } from '../src/delivery/email/mail.transport.js';
import { OutboxWorker } from '../src/delivery/outbox/outbox.worker.js';
import { customerWithContract, seedItem, type BillingFixture } from './helpers/billing.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let operator: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let owner: Awaited<ReturnType<typeof signIn>>;
let treasury: Awaited<ReturnType<typeof signIn>>;
let worker: OutboxWorker;
let mail: LogMailTransport;
const fx: BillingFixture = { tenantId: '', bankAccountId: '', item: {} };
const inv: Record<string, { id: string; number: string }> = {};
let packageId = '';
let token = '';

beforeAll(async () => {
  await resetDatabase();
  fx.tenantId = (await seedTenant()).tenantId;
  t = await createTestApp(fx.tenantId);
  worker = t.app.get(OutboxWorker);
  mail = t.app.get(MAIL_TRANSPORT);
  operator = await signIn(t.app, 'operator@example.hr', ['billing_operator', 'billing_admin']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver']);
  owner = await signIn(t.app, 'owner@example.hr', ['org_owner']);
  treasury = await signIn(t.app, 'treasury@example.hr', ['tax_manager', 'treasury']);
  const bank = await treasury.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR3523400091100123450', label: 'PBZ', reason: 'setup' }).expect(201);
  await finance.post(`/api/approvals/${bank.body.id}/approve`, {}).expect(201);
  fx.bankAccountId = (await finance.get('/api/bank-accounts')).body[0].id;
  await ownerQuery(`INSERT INTO tax_rule_set (tenant_id, version, valid_from, rules, note) VALUES ($1, 1, '2026-01-01', $2, 'test')`, [fx.tenantId, JSON.stringify(LAUNCH_RULES)]);
  await seedItem(fx, 'PLAT-SUB', 'recurring', 'service', '400.00', 'month', { hr: 'Pretplata', en: 'Subscription' }, '58.29.36');
  await customerWithContract(fx, { name: 'Alfa d.o.o.', country: 'HR', oib: '12345678903', vatId: 'HR12345678903', lang: 'hr', route: 'mer', split: 'combined', number: 'UG-A', lines: [['PLAT-SUB', '1']] });
  await customerWithContract(fx, { name: 'Beta d.o.o.', country: 'RS', taxId: '100000001', lang: 'en', route: 'email', split: 'combined', number: 'UG-B', lines: [['PLAT-SUB', '1']] });
  const runId = (await operator.post('/api/invoice-runs', { billingMonth: '2026-11', invoiceDate: '2026-11-30' }).expect(201)).body.id;
  const req = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: 'November' }).expect(201);
  await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
  for (const i of (await operator.get(`/api/invoice-runs/${runId}`)).body.invoices) inv[i.customerName.split(' ')[0]] = { id: i.id, number: i.number };
  await worker.runOnce(); // route, send to MER
  await ownerQuery(`UPDATE outbox SET available_at = now() WHERE topic = 'mer.status' AND processed_at IS NULL`);
  await worker.runOnce(); // MER status: delivered and fiscalized
});

afterAll(async () => {
  await t?.close();
});

describe('compliance calendar', () => {
  it('lists the monthly deadlines for the past month and the known regulatory dates', async () => {
    const items = (await operator.get('/api/compliance/calendar?from=2026-12&to=2027-01').expect(200)).body as { id: string; due: string; status: string; overdue: boolean; key: string | null }[];
    const nov = items.filter((i) => i.id.endsWith(':2026-11'));
    expect(nov.map((i) => [i.key, i.due, i.status])).toEqual([
      ['bookkeeper_package', '2026-12-05', 'open'],
      ['month_close', '2026-12-15', 'open'],
      ['mer_reports', '2026-12-20', 'open'],
      ['vat_return', '2026-12-20', 'external'],
    ]);
    expect(nov[0]!.overdue).toBe(true);
    expect(items.filter((i) => i.key === 'kpd-2025-amendments')).toHaveLength(1);
    // Reading again does not add the known dates twice.
    const again = (await operator.get('/api/compliance/calendar?from=2026-12&to=2027-01').expect(200)).body as { key: string | null }[];
    expect(again.filter((i) => i.key === 'kpd-2025-amendments')).toHaveLength(1);
  });

  it('takes one-off dates from the tax owner and marks them done', async () => {
    await operator.post('/api/compliance/events', { titleHr: 'Pregled poreznih pravila', titleEn: 'Tax rule review', category: 'tax', dueOn: '2026-12-28' }).expect(403);
    const e = await treasury.post('/api/compliance/events', { titleHr: 'Pregled poreznih pravila', titleEn: 'Tax rule review', category: 'tax', dueOn: '2026-12-28', note: 'With the adviser' }).expect(201);
    await treasury.post(`/api/compliance/events/${e.body.id}/done`, { note: 'Done on the call' }).expect(201);
    const items = (await operator.get('/api/compliance/calendar?from=2026-12&to=2026-12').expect(200)).body as { id: string; status: string }[];
    expect(items.find((i) => i.id === `event:${e.body.id}`)!.status).toBe('done');
  });
});

describe('month-end check and close', () => {
  it('blocks the close while a payment of an e-invoice is not reported to MER', async () => {
    const customerId = (await ownerQuery<{ customer_id: string }>(`SELECT customer_id FROM invoice WHERE id = $1`, [inv.Alfa!.id]))[0]!.customer_id;
    const pay = (await treasury.post('/api/payments', { customerId, receivedOn: '2026-11-30', amount: '100.00', sellerBankAccountId: fx.bankAccountId, reference: 'x', payerName: 'Alfa' }).expect(201)).body.id;
    await treasury.post(`/api/payments/${pay}/allocations`, { allocations: [{ invoiceId: inv.Alfa!.id, amount: '100.00' }] }).expect(201);
    const s = (await operator.get('/api/compliance/periods/2026-11').expect(200)).body;
    expect(s.checks.map((c: { code: string }) => c.code)).toEqual(['mer_payments_unreported', 'bookkeeper_package_not_sent']);
    expect(s.canClose).toBe(false);
    const refused = await finance.post('/api/compliance/periods/2026-11/close', {}).expect(422);
    expect(refused.body.error.code).toBe('checks_failed');
  });

  it('closes once everything is reported, with a note for the remaining warning', async () => {
    await worker.runOnce(); // the payment report goes to MER
    const s = (await operator.get('/api/compliance/periods/2026-11').expect(200)).body;
    expect(s.checks.map((c: { code: string }) => c.code)).toEqual(['bookkeeper_package_not_sent']);
    await operator.post('/api/compliance/periods/2026-11/close', { note: 'x' }).expect(403);
    const noNote = await finance.post('/api/compliance/periods/2026-11/close', {}).expect(422);
    expect(noNote.body.error.code).toBe('note_required');
    const closed = (await finance.post('/api/compliance/periods/2026-11/close', { note: 'Package goes out tomorrow' }).expect(201)).body;
    expect(closed.close).toMatchObject({ state: 'closed', note: 'Package goes out tomorrow', closedBy: expect.any(String) });
    await finance.post('/api/compliance/periods/2026-11/close', { note: 'again' }).expect(409);
    const cal = (await operator.get('/api/compliance/calendar?from=2026-12&to=2026-12').expect(200)).body as { id: string; status: string }[];
    expect(cal.find((i) => i.id === 'deadline:month_close:2026-11')!.status).toBe('done');
    expect(cal.find((i) => i.id === 'deadline:mer_reports:2026-11')!.status).toBe('done');
  });

  it('refuses to close a month that has not ended, and lets only the owner reopen', async () => {
    const r = await finance.post('/api/compliance/periods/2026-12/close', { note: 'x' }).expect(409);
    expect(r.body.error.code).toBe('period_not_ended');
    await finance.post('/api/compliance/periods/2026-11/reopen', { reason: 'Late correction' }).expect(403);
    const s = (await owner.post('/api/compliance/periods/2026-11/reopen', { reason: 'Late correction' }).expect(201)).body;
    expect(s.close).toMatchObject({ state: 'reopened', reopenReason: 'Late correction' });
  });
});

describe('bookkeeper package', () => {
  it('holds PDFs of documents MER does not carry, lists all documents and VAT by country', async () => {
    // A non-MER supplier invoice, approved, goes in with its file.
    const sup = (await finance.post('/api/suppliers', { name: 'Neural Models Ltd', country: 'IE', vatId: 'IE6388047V', defaultCostCenter: 'ENG' }).expect(201)).body;
    const si = (await operator.post('/api/supplier-invoices', { supplierId: sup.id, number: 'NM-0107', issueDate: '2026-11-20', dueDate: '2026-12-20', currency: 'EUR', netTotal: '4200.00', vatTotal: '0.00', total: '4200.00', taxTreatment: 'reverse_charge_eu' }).expect(201)).body;
    await operator.upload(`/api/supplier-invoices/${si.id}/documents`, Buffer.from('%PDF-1.7 NM'), 'application/pdf', 'NM-0107.pdf').expect(201);
    const req = await operator.post(`/api/supplier-invoices/${si.id}/submit`, {}).expect(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);

    await operator.post('/api/bookkeeper/packages', { period: '2026-11' }).expect(403);
    await treasury.post('/api/bookkeeper/packages', { period: '2026-12' }).expect(409);
    const p = (await treasury.post('/api/bookkeeper/packages', { period: '2026-11' }).expect(201)).body;
    packageId = p.id;
    expect(p).toMatchObject({ version: 1, state: 'prepared', fileName: 'knjigovodja-2026-11-v1.zip' });
    expect(p.contents.outbound).toMatchObject({ total: 2, pdfs: 1, viaMer: 1 });
    expect(p.contents.inbound).toMatchObject({ files: 1, ids: [si.id] });

    const zip = await treasury.agent.get(`/api/bookkeeper/packages/${packageId}/file`).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); }).expect(200);
    const files = unzipSync(new Uint8Array(zip.body as Buffer));
    expect(Object.keys(files).sort()).toEqual(['PROCITAJ.txt', `izlazni/${inv.Beta!.number}.pdf`, 'izlazni_racuni.csv', 'pdv_po_drzavama.csv', 'ulazni/Neural Models Ltd_NM-0107/NM-0107.pdf', 'ulazni_racuni.csv'].sort());
    const out = strFromU8(files['izlazni_racuni.csv']!);
    expect(out).toContain(`${inv.Alfa!.number};račun;2026-11-30`);
    expect(out).toContain('400,00');
    expect(out).toMatch(/MER \(\d+\)/);
    expect(strFromU8(files['pdv_po_drzavama.csv']!)).toContain('HR;HR12345678903');
    expect(strFromU8(files[`izlazni/${inv.Beta!.number}.pdf`]!).slice(0, 5)).toBe('%PDF-');
  });

  it('sends a link only to an approved recipient and logs each download', async () => {
    const none = await treasury.post(`/api/bookkeeper/packages/${packageId}/send`).expect(409);
    expect(none.body.error.code).toBe('no_recipient');
    const r = await treasury.put('/api/bookkeeper/settings', { recipientName: 'Ivana Knjig', recipientEmail: 'ivana@knjigovodstvo.example', reason: 'Our bookkeeper' }).expect(200);
    await treasury.post(`/api/approvals/${r.body.id}/approve`, {}).expect(403);
    await finance.post(`/api/approvals/${r.body.id}/approve`, {}).expect(201);
    const noSender = await treasury.post(`/api/bookkeeper/packages/${packageId}/send`).expect(409);
    expect(noSender.body.error.code).toBe('email_not_configured');
    const er = await operator.post('/api/settings/email/requests', { fromAddress: 'billing@example.hr', fromName: 'Test Billing', reason: 'sender' }).expect(201);
    await owner.post(`/api/approvals/${er.body.id}/approve`, {}).expect(201);

    const sent = (await treasury.post(`/api/bookkeeper/packages/${packageId}/send`).expect(201)).body;
    expect(sent).toMatchObject({ state: 'sent', sentTo: 'ivana@knjigovodstvo.example' });
    const m = mail.sent.at(-1)!;
    expect(m.to).toEqual(['ivana@knjigovodstvo.example']);
    expect(m.attachment).toBeUndefined();
    token = /\/api\/bookkeeper\/download\/([A-Za-z0-9_-]{43})/.exec(m.text)![1]!;

    const dl = await request(t.app.getHttpServer()).get(`/api/bookkeeper/download/${token}`).expect(200);
    expect(dl.headers['content-type']).toContain('application/zip');
    const bad = await request(t.app.getHttpServer()).get(`/api/bookkeeper/download/${'A'.repeat(43)}`).expect(404);
    expect(bad.body.error.code).toBe('link_invalid');
    const view = (await treasury.get(`/api/bookkeeper/packages?period=2026-11`).expect(200)).body[0];
    expect(view.downloads).toHaveLength(1);
  });

  it('keeps a sent package when a new version is prepared, and expired links stop working', async () => {
    const v2 = (await treasury.post('/api/bookkeeper/packages', { period: '2026-11' }).expect(201)).body;
    expect(v2.version).toBe(2);
    const list = (await treasury.get('/api/bookkeeper/packages?period=2026-11').expect(200)).body as { version: number; state: string }[];
    expect(list.map((p) => [p.version, p.state])).toEqual([[2, 'prepared'], [1, 'sent']]);
    await ownerQuery(`UPDATE bookkeeper_package SET token_expires_at = now() - interval '1 minute' WHERE id = $1`, [packageId]);
    await request(t.app.getHttpServer()).get(`/api/bookkeeper/download/${token}`).expect(404);
    // The package file never changes.
    await expect(ownerQuery(`UPDATE bookkeeper_package SET sha256 = repeat('0', 64) WHERE id = $1`, [packageId])).rejects.toThrow(/cannot change/);
  });
});
