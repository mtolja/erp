import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MerMockClient } from '../src/delivery/mer/mer-mock.client.js';
import { MER_CLIENT } from '../src/delivery/mer/mer.service.js';
import { OutboxWorker } from '../src/delivery/outbox/outbox.worker.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';
import { supplierUbl } from './helpers/ubl-sample.js';

let t: TestApp;
let entry: Awaited<ReturnType<typeof signIn>>;
let clerk: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let treasury: Awaited<ReturnType<typeof signIn>>;
let mer: MerMockClient;
let worker: OutboxWorker;
let supplierId = '';
const OBLAK_OIB = '69435151530';
const OBLAK_IBAN = 'HR1723600001101234565';

const byNumber = async (number: string) => (await clerk.get('/api/supplier-invoices')).body.find((i: { number: string }) => i.number === number);
const codes = (inv: { checks: { code: string }[] }) => inv.checks.map((c) => c.code);

beforeAll(async () => {
  await resetDatabase();
  const { tenantId } = await seedTenant();
  t = await createTestApp(tenantId);
  mer = t.app.get(MER_CLIENT);
  worker = t.app.get(OutboxWorker);
  entry = await signIn(t.app, 'unos@example.hr', ['supplier_invoice_entry']);
  clerk = await signIn(t.app, 'ap@example.hr', ['ap_clerk']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver', 'org_owner']);
  treasury = await signIn(t.app, 'treasury@example.hr', ['treasury']);
});

afterAll(async () => {
  await t?.close();
});

describe('suppliers', () => {
  it('adds a supplier and refuses a second one with the same OIB', async () => {
    const s = await clerk.post('/api/suppliers', { name: 'Oblak Hosting d.o.o.', country: 'HR', oib: OBLAK_OIB, vatId: `HR${OBLAK_OIB}`, emailDomains: ['oblak.example'], defaultCostCenter: 'IT-INFRA' }).expect(201);
    supplierId = s.body.id;
    const dup = await clerk.post('/api/suppliers', { name: 'Oblak again', country: 'HR', oib: OBLAK_OIB }).expect(409);
    expect(dup.body.error.code).toBe('duplicate_supplier');
    await treasury.post('/api/suppliers', { name: 'X', country: 'HR' }).expect(403);
  });

  it('takes bank details only after a second person approves them', async () => {
    const req = await clerk.post(`/api/suppliers/${supplierId}/bank-accounts`, { iban: OBLAK_IBAN, verification: 'Called Ana Horvat on the number in the contract', reason: 'New supplier' }).expect(201);
    expect((await clerk.get(`/api/suppliers/${supplierId}`)).body.bankAccounts).toHaveLength(0);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const s = (await clerk.get(`/api/suppliers/${supplierId}`)).body;
    expect(s.bankAccounts.map((b: { iban: string }) => b.iban)).toEqual([OBLAK_IBAN]);
  });
});

describe('MER inbox', () => {
  it('imports received e-invoices once, keeps the XML and matches the supplier by OIB', async () => {
    mer.addInboxDocument(supplierUbl({ number: 'OB-100' }), { oib: OBLAK_OIB, name: 'Oblak Hosting d.o.o.' });
    mer.addInboxDocument(supplierUbl({ number: 'NN-7', supplierOib: '94577403194', supplierName: 'Nepoznat d.o.o.' }), { oib: '94577403194', name: 'Nepoznat d.o.o.' });
    await entry.post('/api/supplier-invoices/mer-inbox/poll').expect(201);
    await worker.runOnce();
    // A second poll overlaps the first and must not import anything twice.
    await entry.post('/api/supplier-invoices/mer-inbox/poll').expect(201);
    await worker.runOnce();
    const list = (await clerk.get('/api/supplier-invoices').expect(200)).body;
    expect(list).toHaveLength(2);

    const ob = await byNumber('OB-100');
    expect(ob).toMatchObject({ source: 'mer', state: 'received', supplierName: 'Oblak Hosting d.o.o.', total: '1250.00', currency: 'EUR', costCenter: 'IT-INFRA', iban: OBLAK_IBAN });
    // The tax treatment is our coding, so it is still missing; the IBAN matches the approved one.
    expect(codes(ob)).toEqual(['missing_field']);
    const nn = await byNumber('NN-7');
    expect(codes(nn)).toContain('supplier_unknown');
    expect(nn.senderName).toBe('Nepoznat d.o.o.');

    const full = (await clerk.get(`/api/supplier-invoices/${ob.id}`)).body;
    expect(full.documents).toHaveLength(1);
    const file = await clerk.get(`/api/supplier-invoices/${ob.id}/documents/${full.documents[0].id}`).expect(200);
    expect(file.headers['content-security-policy']).toContain('sandbox');
    expect(file.headers['content-type']).toContain('application/xml');
    expect(file.text).toContain('OB-100');
    const calls = await ownerQuery<{ operation: string }>(`SELECT operation FROM provider_call WHERE supplier_invoice_id = $1`, [ob.id]);
    expect(calls.map((c) => c.operation)).toContain('receive');
  });

  it('lets only the coding of an e-invoice change, then approves it by a second person', async () => {
    const ob = await byNumber('OB-100');
    const locked = await clerk.put(`/api/supplier-invoices/${ob.id}`, { total: '1.00' }).expect(422);
    expect(locked.body.error.code).toBe('mer_data_locked');
    const coded = (await clerk.put(`/api/supplier-invoices/${ob.id}`, { taxTreatment: 'domestic_vat' }).expect(200)).body;
    expect(coded.checks).toEqual([]);
    const req = await clerk.post(`/api/supplier-invoices/${ob.id}/submit`, { reason: 'Hosting November' }).expect(201);
    expect((await clerk.get(`/api/supplier-invoices/${ob.id}`)).body.state).toBe('in_approval');
    // Content is frozen in approval.
    await clerk.put(`/api/supplier-invoices/${ob.id}`, { costCenter: 'OTHER' }).expect(409);
    await clerk.post(`/api/approvals/${req.body.id}/approve`, {}).expect(403);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    expect((await clerk.get(`/api/supplier-invoices/${ob.id}`)).body.state).toBe('approved');
    await entry.post(`/api/supplier-invoices/${ob.id}/paid`, { paidOn: '2026-12-20' }).expect(403);
    const paid = (await treasury.post(`/api/supplier-invoices/${ob.id}/paid`, { paidOn: '2026-12-20', reference: 'HR00 5521' }).expect(201)).body;
    expect(paid).toMatchObject({ state: 'paid', paidOn: '2026-12-20' });
  });

  it('holds a changed IBAN and a possible duplicate until someone checks them', async () => {
    mer.addInboxDocument(supplierUbl({ number: 'OB-100', iban: 'HR6623400091110651272' }), { oib: OBLAK_OIB, name: 'Oblak Hosting d.o.o.' });
    await entry.post('/api/supplier-invoices/mer-inbox/poll').expect(201);
    await worker.runOnce();
    const list = (await clerk.get('/api/supplier-invoices?state=received')).body.filter((i: { number: string }) => i.number === 'OB-100');
    expect(list).toHaveLength(1);
    const again = list[0];
    expect(codes(again)).toEqual(expect.arrayContaining(['iban_unverified', 'possible_duplicate']));
    await clerk.put(`/api/supplier-invoices/${again.id}`, { taxTreatment: 'domestic_vat' }).expect(200);
    const held = await clerk.post(`/api/supplier-invoices/${again.id}/submit`, {}).expect(409);
    expect(held.body.error.code).toBe('on_hold');
    const released = (await clerk.post(`/api/supplier-invoices/${again.id}/release-hold`, { note: 'Called Ana Horvat: it is a duplicate, will reject' }).expect(201)).body;
    expect(released.onHold).toBe(false);
  });

  it('reports a rejected e-invoice to the Tax Administration through MER by the 20th of next month', async () => {
    const nn = await byNumber('NN-7');
    await entry.post(`/api/supplier-invoices/${nn.id}/reject`, { reasonType: 'O', reason: 'Not our order' }).expect(403);
    const r = (await clerk.post(`/api/supplier-invoices/${nn.id}/reject`, { reasonType: 'O', reason: 'Not our order' }).expect(201)).body;
    expect(r).toMatchObject({ state: 'rejected', rejectionReport: 'queued', rejectionReportDue: '2027-01-20' });
    await worker.runOnce();
    const after = (await clerk.get(`/api/supplier-invoices/${nn.id}`)).body;
    expect(after.rejectionReport).toBe('reported');
    expect(mer.rejections.at(-1)).toMatchObject({ electronicId: Number(nn.merElectronicId), rejectionReasonType: 'O', rejectionReasonDescription: 'Not our order' });
    await clerk.post(`/api/supplier-invoices/${nn.id}/reject`, { reasonType: 'O', reason: 'again' }).expect(409);
  });
});

describe('manual entry of non-MER invoices', () => {
  let draftId = '';

  it('starts a draft that needs its document before it can go to approval', async () => {
    const d = (await entry.post('/api/supplier-invoices', { supplierId, number: 'INV-9', issueDate: '2026-12-02', dueDate: '2027-01-01', currency: 'EUR', netTotal: '200.00', vatTotal: '50.00', total: '250.00', taxTreatment: 'domestic_vat' }).expect(201)).body;
    draftId = d.id;
    expect(d).toMatchObject({ source: 'upload', state: 'draft', costCenter: 'IT-INFRA' });
    expect(codes(d)).toEqual(['no_document']);
    const blocked = await entry.post(`/api/supplier-invoices/${draftId}/submit`, {}).expect(422);
    expect(blocked.body.error.code).toBe('checks_failed');
  });

  it('accepts PDF, image or XML uploads only', async () => {
    const bad = await entry.upload(`/api/supplier-invoices/${draftId}/documents`, Buffer.from('hello'), 'text/plain', 'a.txt').expect(422);
    expect(bad.body.error.code).toBe('unsupported_type');
    const ok = (await entry.upload(`/api/supplier-invoices/${draftId}/documents`, Buffer.from('%PDF-1.7 test'), 'application/pdf', 'INV-9.pdf').expect(201)).body;
    expect(ok.checks).toEqual([]);
    expect(ok.documents[0]).toMatchObject({ fileName: 'INV-9.pdf', mediaType: 'application/pdf' });
  });

  it('fills an empty draft from an uploaded e-invoice XML', async () => {
    const d = (await entry.post('/api/supplier-invoices', {}).expect(201)).body;
    const filled = (await entry.upload(`/api/supplier-invoices/${d.id}/documents`, Buffer.from(supplierUbl({ number: 'XML-1', net: '80.00' })), 'application/xml', 'XML-1.xml').expect(201)).body;
    expect(filled).toMatchObject({ number: 'XML-1', supplierId, netTotal: '80.00', vatTotal: '20.00', total: '100.00', issueDate: '2026-12-01' });
  });

  it('never lets the person who entered an invoice approve it', async () => {
    const d = (await finance.post('/api/supplier-invoices', { supplierId, number: 'SELF-1', issueDate: '2026-12-02', dueDate: '2027-01-01', currency: 'EUR', netTotal: '10.00', vatTotal: '2.50', total: '12.50', taxTreatment: 'domestic_vat' }).expect(201)).body;
    await finance.upload(`/api/supplier-invoices/${d.id}/documents`, Buffer.from('%PDF-1.7'), 'application/pdf', 's.pdf').expect(201);
    const req = await finance.post(`/api/supplier-invoices/${d.id}/submit`, {}).expect(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(403);
  });
});
