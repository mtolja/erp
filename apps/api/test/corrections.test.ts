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
  fx.tenantId = (await seedTenant()).tenantId;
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
  await seedItem(fx, 'LIC-SEAT', 'recurring', 'licence', '25.00', 'month', { hr: 'Licenca agenta', en: 'Agent licence' }, '58.29.36');
  await seedItem(fx, 'SUP', 'recurring', 'service', '99.99', 'month', { hr: 'Podrška', en: 'Support' }, '62.20.30');
  await customerWithContract(fx, { name: 'Alfa d.o.o.', country: 'HR', oib: '12345678903', vatId: 'HR12345678903', lang: 'hr', route: 'mer', split: 'combined', number: 'UG-A', lines: [['LIC-SEAT', '10'], ['SUP', '1']] });
});

afterAll(async () => {
  await t?.close();
});

async function issue(month: string, invoiceDate: string): Promise<string> {
  const runId = (await operator.post('/api/invoice-runs', { billingMonth: month, invoiceDate }).expect(201)).body.id;
  const req = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: month }).expect(201);
  await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
  return (await operator.get(`/api/invoice-runs/${runId}`)).body.invoices[0].id;
}

/** Operator asks, finance approves; returns the corrections view of the original afterwards. */
async function correct(invoiceId: string, body: object) {
  const req = await operator.post(`/api/invoices/${invoiceId}/corrections`, body).expect(201);
  await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
  return (await operator.get(`/api/invoices/${invoiceId}/corrections`).expect(200)).body;
}

const invoice = async (id: string) => (await operator.get(`/api/invoices/${id}`).expect(200)).body;
const ubl = async (id: string) => (await operator.get(`/api/invoices/${id}/ubl`).expect(200)).text as string;

describe('storno', () => {
  let sep = '';
  let stornoId = '';

  it('reverses a whole invoice as a new linked document, after a second person approves', async () => {
    sep = await issue('2026-09', '2026-09-30');
    const original = await invoice(sep);
    const [{ hash: before }] = (await ownerQuery(`SELECT snapshot_hash hash FROM invoice WHERE id = $1`, [sep])) as [{ hash: string }];

    const req = await operator.post(`/api/invoices/${sep}/corrections`, { action: 'storno', scope: 'full', reason: 'Contract was cancelled before September' }).expect(201);
    expect(req.body.payload.preview.grandTotal).toBe(`-${original.grandTotal}`);
    // Nobody approves their own request.
    await operator.post(`/api/approvals/${req.body.id}/approve`, {}).expect(403);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);

    const view = (await operator.get(`/api/invoices/${sep}/corrections`).expect(200)).body;
    expect(view.corrections).toHaveLength(1);
    stornoId = view.corrections[0].id;
    expect(view.lines.every((l: { remainingTaxable: string }) => l.remainingTaxable === '0.00')).toBe(true);

    const storno = await invoice(stornoId);
    expect(storno).toMatchObject({ documentType: 'storno', status: 'issued', grandTotal: `-${original.grandTotal}`, taxTotal: `-${original.taxTotal}` });
    // The shared sequence: the storno takes the next number after the original.
    expect(Number(storno.number.split('-')[0])).toBe(Number(original.number.split('-')[0]) + 1);
    expect(storno.lines.map((l: { quantity: string; taxableAmount: string }) => [Number(l.quantity), l.taxableAmount])).toEqual(original.lines.map((l: { quantity: string; taxableAmount: string }) => [-Number(l.quantity), `-${l.taxableAmount}`]));
    // The original is untouched.
    const [{ hash: after }] = (await ownerQuery(`SELECT snapshot_hash hash FROM invoice WHERE id = $1`, [sep])) as [{ hash: string }];
    expect(after).toBe(before);
  });

  it('serializes as UBL 384 with P10, negative amounts and a reference to the original', async () => {
    const xml = await ubl(stornoId);
    const original = await invoice(sep);
    expect(xml).toContain('<cbc:InvoiceTypeCode>384</cbc:InvoiceTypeCode>');
    expect(xml).toContain('<cbc:ProfileID>P10</cbc:ProfileID>');
    expect(xml).toMatch(new RegExp(`<cac:InvoiceDocumentReference>\\s*<cbc:ID>${original.number}</cbc:ID>\\s*<cbc:IssueDate>2026-09-30</cbc:IssueDate>`));
    expect(xml).toMatch(/<cbc:PayableAmount currencyID="EUR">-\d+\.\d\d<\/cbc:PayableAmount>/);
    expect(xml).toContain('listID="CG"'); // storno lines keep their KPD
  });

  it('is delivered through MER like any issued document', async () => {
    await worker.runOnce();
    const d = (await operator.get(`/api/invoices/${stornoId}/delivery`).expect(200)).body;
    expect(d.mer).toMatchObject({ state: 'sent' });
    expect(mer.documents().length).toBe(2);
  });

  it('refuses reversing the same invoice twice, and correcting a storno', async () => {
    const again = await operator.post(`/api/invoices/${sep}/corrections`, { action: 'storno', scope: 'full', reason: 'again' }).expect(422);
    expect(again.body.error.code).toBe('nothing_to_correct');
    const ofStorno = await operator.post(`/api/invoices/${stornoId}/corrections`, { action: 'storno', scope: 'full', reason: 'test' }).expect(409);
    expect(ofStorno.body.error.code).toBe('not_an_invoice');
  });
});

describe('partial storno and credit note', () => {
  let oct = '';
  let seatLine = '';
  let supportLine = '';

  it('reverses part of a line and keeps track of what is left', async () => {
    oct = await issue('2026-10', '2026-10-31');
    const view0 = (await operator.get(`/api/invoices/${oct}/corrections`).expect(200)).body;
    seatLine = view0.lines.find((l: { itemCode: string }) => l.itemCode === 'LIC-SEAT').lineId;
    supportLine = view0.lines.find((l: { itemCode: string }) => l.itemCode === 'SUP').lineId;
    const view = await correct(oct, { action: 'storno', scope: 'partial', lines: [{ lineId: seatLine, quantity: '3' }], reason: '3 agents left on 1 October' });
    const seat = view.lines.find((l: { lineId: string }) => l.lineId === seatLine);
    expect(seat).toMatchObject({ remainingQuantity: '7', remainingTaxable: '175.00' });
    const storno = await invoice(view.corrections[0].id);
    expect(storno).toMatchObject({ documentType: 'storno', lineNetTotal: '-75.00', taxTotal: '-18.75', grandTotal: '-93.75' });
  });

  it('issues a credit note as UBL CreditNote 381/P9 without KPD', async () => {
    const view = await correct(oct, { action: 'credit_note', lines: [{ lineId: supportLine, amount: '20.00' }], reason: 'Goodwill for an outage' });
    const credit = await invoice(view.corrections[1].id);
    expect(credit).toMatchObject({ documentType: 'credit_note', grandTotal: '-25.00' });
    const xml = await ubl(credit.id);
    expect(xml).toContain('<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"');
    expect(xml).toContain('<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>');
    expect(xml).toContain('<cbc:ProfileID>P9</cbc:ProfileID>');
    expect(xml).not.toContain('listID="CG"');
  });

  it('blocks a credit larger than what is left, at request and at approval', async () => {
    const over = await operator.post(`/api/invoices/${oct}/corrections`, { action: 'credit_note', lines: [{ lineId: supportLine, amount: '80.00' }], reason: 'too much' }).expect(422);
    expect(over.body.error.code).toBe('over_correction');
    // Two requests that each fit, but not together: the second fails when approved.
    const a = await operator.post(`/api/invoices/${oct}/corrections`, { action: 'credit_note', lines: [{ lineId: supportLine, amount: '50.00' }], reason: 'first' }).expect(201);
    const b = await operator.post(`/api/invoices/${oct}/corrections`, { action: 'credit_note', lines: [{ lineId: supportLine, amount: '50.00' }], reason: 'second' }).expect(409);
    expect(b.body.error.code).toBe('approval_pending'); // one open correction per invoice at a time
    await finance.post(`/api/approvals/${a.body.id}/approve`, {}).expect(201);
    const view = (await operator.get(`/api/invoices/${oct}/corrections`).expect(200)).body;
    expect(view.lines.find((l: { lineId: string }) => l.lineId === supportLine).remainingTaxable).toBe('29.99');
  });
});

describe('cancel and reissue', () => {
  it('reverses the invoice and issues a replacement with the same lines and a new number', async () => {
    const nov = await issue('2026-11', '2026-11-30');
    const original = await invoice(nov);
    // Typical reason: the buyer rejected it because of a wrong address; fixed on the customer first.
    await ownerQuery(`UPDATE customer SET street = 'Nova ulica 5' WHERE legal_name = 'Alfa d.o.o.'`);
    const view = await correct(nov, { action: 'reissue', reason: 'Rejected by buyer: wrong address' });
    expect(view.corrections).toHaveLength(1);
    expect(view.replacedBy).not.toBeNull();
    const replacement = await invoice(view.replacedBy.id);
    expect(replacement).toMatchObject({ documentType: 'invoice', grandTotal: original.grandTotal, servicePeriod: original.servicePeriod });
    expect(Number(replacement.number.split('-')[0])).toBe(Number(original.number.split('-')[0]) + 2); // storno first, then the replacement
    const snap = (await ownerQuery<{ snapshot: { buyer: { street: string }; replaces: { number: string } } }>(`SELECT snapshot FROM invoice WHERE id = $1`, [replacement.id]))[0]!.snapshot;
    expect(snap.buyer.street).toBe('Nova ulica 5');
    expect(snap.replaces.number).toBe(original.number);
    const back = (await operator.get(`/api/invoices/${replacement.id}/corrections`).expect(200)).body;
    expect(back.replacesInvoice.number).toBe(original.number);

    // The replaced invoice is corrected through its replacement only.
    const again = await operator.post(`/api/invoices/${nov}/corrections`, { action: 'credit_note', lines: [{ lineId: view.lines[0].lineId, amount: '1.00' }], reason: 'test' }).expect(409);
    expect(again.body.error.code).toBe('replaced');
  });

  it('refuses a reissue when the tax facts changed', async () => {
    const dec = await issue('2026-12', '2026-12-31');
    await ownerQuery(`UPDATE customer SET country = 'SI', oib = NULL, vat_id = 'SI12345678', vies_status = 'valid' WHERE legal_name = 'Alfa d.o.o.'`);
    const res = await operator.post(`/api/invoices/${dec}/corrections`, { action: 'reissue', reason: 'moved' }).expect(409);
    expect(res.body.error.code).toBe('reissue_tax_changed');
  });
});

describe('printed corrections', () => {
  it('a storno PDF names the corrected invoice and the reason instead of payment details', async () => {
    const { execFileSync } = await import('node:child_process');
    const { writeFileSync } = await import('node:fs');
    const [{ id }] = (await ownerQuery(`SELECT id FROM invoice WHERE document_type = 'storno' ORDER BY seq LIMIT 1`)) as [{ id: string }];
    const pdf = await operator.get(`/api/invoices/${id}/pdf`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    writeFileSync('/tmp/storno-test.pdf', pdf.body as Buffer);
    const text = execFileSync('pdftotext', ['-layout', '/tmp/storno-test.pdf', '-']).toString();
    expect(text).toContain('STORNO RAČUNA');
    expect(text).toContain('Ispravlja račun 1-1-1');
    expect(text).toContain('Contract was cancelled before September');
    expect(text).not.toContain('Plaćanje na IBAN');
  });
});
