import { execFileSync } from 'node:child_process';
import { LAUNCH_RULES } from '@erp/domain';
import bwipjs from 'bwip-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerWithContract, seedItem, type BillingFixture } from './helpers/billing.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let operator: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let taxManager: Awaited<ReturnType<typeof signIn>>;
const fx: BillingFixture = { tenantId: '', bankAccountId: '', item: {} };
let alfaId = '';
let logoSha = '';

/** pdftotext (poppler) lets the test read the PDF's words; skipped where it is not installed. */
function pdfText(pdf: Buffer): string | null {
  try {
    return execFileSync('pdftotext', ['-layout', '-', '-'], { input: pdf }).toString('utf8');
  } catch {
    return null;
  }
}

function binary(res: { body: unknown }) {
  return res.body as Buffer;
}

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
  await seedItem(fx, 'PLAT-SUB', 'recurring', 'service', '450.00', 'month', { hr: 'Pretplata na platformu', en: 'Platform subscription' }, '58.29.36');
  await seedItem(fx, 'LIC-AGENT', 'recurring', 'licence', '25.00', 'month', { hr: 'Licenca za agenta', en: 'Agent licence' }, '58.29.36');
  alfaId = await customerWithContract(fx, { name: 'Alfa d.o.o.', country: 'HR', oib: '12345678903', vatId: 'HR12345678903', lang: 'hr', route: 'mer', split: 'combined', number: 'UG-A', lines: [['PLAT-SUB', '1']] });
  await customerWithContract(fx, { name: 'Beta d.o.o.', country: 'RS', taxId: '100000001', lang: 'en', route: 'email', split: 'combined', number: 'UG-B', lines: [['PLAT-SUB', '1'], ['LIC-AGENT', '2']] });
});

afterAll(async () => {
  await t?.close();
});

const settings = (over: Record<string, unknown> = {}) => ({
  layout: 'modern',
  accentColor: '#1F4E79',
  logoSha256: null,
  footer: { hr: 'Upisano kod Trgovačkog suda u Zagrebu', en: 'Registered at the Commercial Court in Zagreb' },
  terms: { prices: { hr: 'Cijene su bez PDV-a.', en: 'Prices are net of VAT.' }, wht: { hr: 'Porez po odbitku snosi kupac.', en: 'Withholding tax is borne by the customer.' } },
  show: { kpd: true, contractPo: true, terms: true },
  reason: 'brand refresh',
  ...over,
});

describe('logos', () => {
  it('stores a PNG by its hash, and the same file twice only once', async () => {
    const png = await bwipjs.toBuffer({ bcid: 'code128', text: 'LOGO', scale: 2 });
    const a = await operator.upload('/api/settings/document-assets', png, 'image/png', 'logo.png').expect(201);
    const b = await operator.upload('/api/settings/document-assets', png, 'image/png', 'logo.png').expect(201);
    expect(a.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(b.body.sha256).toBe(a.body.sha256);
    logoSha = a.body.sha256;
    const back = await operator.get(`/api/settings/document-assets/${logoSha}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(binary(back).equals(png)).toBe(true);
  });

  it('refuses a file that is not really a PNG or JPEG, whatever its content type says', async () => {
    const res = await operator.upload('/api/settings/document-assets', Buffer.from('<svg onload="alert(1)"/>'), 'image/png', 'logo.png').expect(422);
    expect(res.body.error.code).toBe('asset_type');
  });

  it('lets only template editors upload', async () => {
    await taxManager.upload('/api/settings/document-assets', Buffer.from([0x89]), 'image/png').expect(403);
  });
});

describe('template settings', () => {
  it('uses built-in defaults until a version is approved', async () => {
    const res = (await operator.get('/api/settings/document-template').expect(200)).body;
    expect(res.current).toMatchObject({ version: null, layout: 'classic' });
    expect(res.current.terms.wht.en).toContain('withholding tax');
  });

  it('refuses an unknown logo and an invalid colour', async () => {
    expect((await operator.post('/api/settings/document-template/requests', settings({ logoSha256: 'a'.repeat(64) })).expect(422)).body.error.code).toBe('logo_missing');
    await operator.post('/api/settings/document-template/requests', settings({ accentColor: 'teal' })).expect(422);
  });

  it('applies a new version when the tax-compliance owner approves it', async () => {
    const req = await operator.post('/api/settings/document-template/requests', settings({ logoSha256: logoSha })).expect(201);
    await operator.post(`/api/approvals/${req.body.id}/approve`, {}).expect(403);
    await taxManager.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const res = (await operator.get('/api/settings/document-template')).body;
    expect(res.current).toMatchObject({ version: 1, layout: 'modern', accentColor: '#1f4e79', logoSha256: logoSha });
    expect(res.versions).toHaveLength(1);
  });

  it('keeps versions append-only in the database', async () => {
    await expect(ownerQuery(`UPDATE document_template SET layout = 'compact'`)).rejects.toThrow();
  });
});

describe('invoice PDFs', () => {
  let runId = '';
  let alfaInvoice = '';
  let betaInvoice = '';

  const getPdf = (url: string) =>
    operator.get(url).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  it('prints a preview with a watermark and no payment code, in the customer language', async () => {
    runId = (await operator.post('/api/invoice-runs', { billingMonth: '2026-11', invoiceDate: '2026-11-30' }).expect(201)).body.id;
    const run = (await operator.get(`/api/invoice-runs/${runId}`)).body;
    alfaInvoice = run.invoices.find((i: { customerName: string }) => i.customerName === 'Alfa d.o.o.').id;
    betaInvoice = run.invoices.find((i: { customerName: string }) => i.customerName === 'Beta d.o.o.').id;
    const res = await getPdf(`/api/invoices/${alfaInvoice}/pdf`).expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(binary(res).subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfText(binary(res));
    if (text) {
      expect(text).toContain('RAČUN');
      expect(text).toContain('Nacrt — nije izdani račun');
      expect(text).toContain('Pretplata na platformu');
      expect(text).toContain('562,50 EUR'); // 450.00 + 25 % VAT
      expect(text).toContain('Kod za plaćanje ispisuje se na izdanom računu');
      // Commercial terms print for foreign customers only.
      expect(text).not.toContain('Porez po odbitku snosi kupac');
    }
    expect((await operator.get(`/api/invoices/${alfaInvoice}/documents`)).body).toEqual([]);
  });

  it('prints English with the commercial terms for a foreign customer, and can try another layout', async () => {
    const res = await getPdf(`/api/invoices/${betaInvoice}/pdf?layout=compact`).expect(200);
    const text = pdfText(binary(res));
    if (text) {
      expect(text).toContain('INVOICE');
      expect(text).toContain('Withholding tax is borne by the customer.');
      expect(text).toContain('Agent licence');
    }
    await operator.get(`/api/invoices/${betaInvoice}/pdf?layout=fancy`).expect(422);
  });

  it('lets a billing operator give a customer its own layout, which makes the preview stale', async () => {
    await operator.put(`/api/customers/${alfaId}/document-layout`, { layout: 'compact' }).expect(200);
    expect((await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: 'November' }).expect(409)).body.error.code).toBe('run_stale');
    await operator.post(`/api/invoice-runs/${runId}/recalculate`, {}).expect(201);
    // Recalculating replaces the preview invoices, so look them up again.
    const run = (await operator.get(`/api/invoice-runs/${runId}`)).body;
    alfaInvoice = run.invoices.find((i: { customerName: string }) => i.customerName === 'Alfa d.o.o.').id;
    betaInvoice = run.invoices.find((i: { customerName: string }) => i.customerName === 'Beta d.o.o.').id;
  });

  it('freezes the template into the snapshot at issue and stores the PDF once', async () => {
    const req = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: 'November' }).expect(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const [snap] = await ownerQuery(`SELECT snapshot FROM invoice WHERE id = $1`, [alfaInvoice]);
    expect(snap?.snapshot.template).toMatchObject({ version: 1, layout: 'compact', logoSha256: logoSha });

    const first = await getPdf(`/api/invoices/${alfaInvoice}/pdf`).expect(200);
    const sha = first.headers['x-document-sha256'];
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    const text = pdfText(binary(first));
    if (text) {
      expect(text).not.toContain('Nacrt');
      expect(text).toContain('1-1-1');
      expect(text).toContain('HUB3 (PDF417)');
      expect(text).toContain('HR00 26-11-1');
    }
    const docs = (await operator.get(`/api/invoices/${alfaInvoice}/documents`)).body;
    expect(docs).toMatchObject([{ version: 1, kind: 'pdf', reason: 'original', sha256: sha }]);

    // A later template change does not touch the issued document.
    const change = await operator.post('/api/settings/document-template/requests', settings({ layout: 'classic', accentColor: '#aa0000' })).expect(201);
    await taxManager.post(`/api/approvals/${change.body.id}/approve`, {}).expect(201);
    const again = await getPdf(`/api/invoices/${alfaInvoice}/pdf?layout=modern`).expect(200);
    expect(again.headers['x-document-sha256']).toBe(sha);
    expect(binary(again).equals(binary(first))).toBe(true);
  });

  it('prints an EPC QR code for a foreign euro payer', async () => {
    const res = await getPdf(`/api/invoices/${betaInvoice}/pdf`).expect(200);
    const text = pdfText(binary(res));
    if (text) expect(text).toContain('EPC QR (SEPA)');
  });

  it('creates the Croatian e-invoice once, with the issued PDF inside and the approver as operator', async () => {
    expect((await operator.get(`/api/invoices/${alfaInvoice}/e-invoice-check`).expect(200)).body).toEqual([]);
    const first = await getPdf(`/api/invoices/${alfaInvoice}/ubl`).expect(200);
    expect(first.headers['content-type']).toContain('application/xml');
    const xml = binary(first).toString('utf8');
    expect(xml).toContain('<cbc:ID>1-1-1</cbc:ID>');
    expect(xml).toContain('<cbc:ItemClassificationCode listID="CG">58.29.36</cbc:ItemClassificationCode>');
    expect(xml).toMatch(/<cac:SellerContact>\s*<cbc:ID>\d{11}<\/cbc:ID>\s*<cbc:Name>[^<]+<\/cbc:Name>/);
    const pdfSha = (await operator.get(`/api/invoices/${alfaInvoice}/documents`)).body.find((d: { kind: string }) => d.kind === 'pdf').sha256;
    const embedded = /<cbc:EmbeddedDocumentBinaryObject[^>]*>([^<]+)</.exec(xml)?.[1] ?? '';
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(Buffer.from(embedded, 'base64')).digest('hex')).toBe(pdfSha);
    const again = await getPdf(`/api/invoices/${alfaInvoice}/ubl`).expect(200);
    expect(again.headers['x-document-sha256']).toBe(first.headers['x-document-sha256']);
    expect((await operator.get(`/api/invoices/${alfaInvoice}/documents`)).body.map((d: { kind: string }) => d.kind).sort()).toEqual(['pdf', 'ubl']);
  });

  it('refuses an e-invoice for a foreign buyer and says why', async () => {
    const check = (await operator.get(`/api/invoices/${betaInvoice}/e-invoice-check`).expect(200)).body.map((p: { code: string }) => p.code);
    expect(check).toEqual(expect.arrayContaining(['buyer_oib', 'buyer_not_hr']));
    const res = await operator.get(`/api/invoices/${betaInvoice}/ubl`).expect(422);
    expect(res.body.error.code).toBe('e_invoice_invalid');
  });

  it('refuses an e-invoice for a preview', async () => {
    const preview = (await operator.post('/api/invoice-runs', { billingMonth: '2026-12', invoiceDate: '2026-12-31' }).expect(201)).body.id;
    const inv = (await operator.get(`/api/invoice-runs/${preview}`)).body.invoices[0].id;
    expect((await operator.get(`/api/invoices/${inv}/ubl`).expect(409)).body.error.code).toBe('not_issued');
  });

  it('keeps stored PDFs immutable', async () => {
    await expect(ownerQuery(`DELETE FROM document_artifact`)).rejects.toThrow();
  });
});
