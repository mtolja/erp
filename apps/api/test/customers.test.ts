import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VIES_CLIENT, type ViesClient } from '../src/customers/vies.client.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let admin: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let pbzId: string;
let ersteId: string;

const viesCalls: string[] = [];
const fakeVies: ViesClient = {
  async check(country, number) {
    viesCalls.push(`${country}${number}`);
    return number === '12345678'
      ? { status: 'valid', reference: 'WAPIAAAAX-123', name: 'SLO D.O.O.', checkedAt: new Date() }
      : { status: 'invalid', reference: 'WAPIAAAAX-124', name: null, checkedAt: new Date() };
  },
};

const croatian = { legalName: 'Kupac d.o.o.', country: 'HR', oib: '12345678903', street: 'Ilica 10', postalCode: '10000', city: 'Zagreb' };

async function approve(id: string) {
  return finance.post(`/api/approvals/${id}/approve`, {}).expect(201);
}

beforeAll(async () => {
  await resetDatabase();
  const tenant = await seedTenant();
  t = await createTestApp(tenant.tenantId, {}, [[VIES_CLIENT, fakeVies]]);
  admin = await signIn(t.app, 'admin@example.hr', ['billing_admin', 'treasury']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver']);
});

afterAll(async () => {
  await t?.close();
});

describe('seller bank accounts', () => {
  it('accepts only PBZ and Erste IBANs, after a second person approves', async () => {
    // HR35 2340 0091 1001 2345 0 is a PBZ-format IBAN with a valid checksum (test data).
    const wrongBank = await admin.post('/api/bank-accounts/requests', { bank: 'ERSTE', iban: 'HR3523400091100123450', label: 'x', reason: 'setup' });
    expect(wrongBank.status).toBe(422);
    const badChecksum = await admin.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR3523400091100123451', label: 'x', reason: 'setup' });
    expect(badChecksum.status).toBe(422);
    const req = await admin.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR35 2340 0091 1001 2345 0', label: 'PBZ main', reason: 'setup' }).expect(201);
    expect((await admin.get('/api/bank-accounts')).body).toHaveLength(0);
    await approve(req.body.id);
    const erste = await admin.post('/api/bank-accounts/requests', { bank: 'ERSTE', iban: 'HR7224020061100123456', label: 'Erste main', reason: 'setup' }).expect(201);
    await approve(erste.body.id);
    const list = (await admin.get('/api/bank-accounts')).body;
    expect(list.map((a: { bank: string; bic: string }) => `${a.bank}:${a.bic}`).sort()).toEqual(['ERSTE:ESBCHR22', 'PBZ:PBZGHR2X']);
    pbzId = list.find((a: { bank: string }) => a.bank === 'PBZ').id;
    ersteId = list.find((a: { bank: string }) => a.bank === 'ERSTE').id;
  });
});

describe('customers', () => {
  let hrId: string;

  it('creates a Croatian customer with spec defaults and a first billing account', async () => {
    const res = await admin.post('/api/customers', { ...croatian, contacts: [{ name: 'Računovodstvo', email: 'racuni@kupac.hr', receivesInvoices: true }] }).expect(201);
    hrId = res.body.id;
    expect(res.body).toMatchObject({ number: 'K-00001', vatId: 'HR12345678903', language: 'hr', deliveryRoute: 'mer', splitProfile: 'combined' });
    expect(res.body.billingAccounts).toEqual([expect.objectContaining({ code: 'K-00001' })]);
    expect(res.body.readiness.map((p: { code: string }) => p.code)).toEqual(['no_bank_account']);
  });

  it('refuses a wrong OIB and a duplicate OIB', async () => {
    const wrong = await admin.post('/api/customers', { ...croatian, oib: '12345678904' }).expect(422);
    expect(wrong.body.error.code).toBe('tax_identity');
    const dup = await admin.post('/api/customers', croatian).expect(409);
    expect(dup.body.error.code).toBe('duplicate_oib');
  });

  it('defaults customers in WHT countries to the split and English', async () => {
    const res = await admin.post('/api/customers', { legalName: 'Srb d.o.o.', country: 'RS', taxId: '100000001', street: 'Knez Mihailova 1', postalCode: '11000', city: 'Beograd' }).expect(201);
    expect(res.body).toMatchObject({ language: 'en', deliveryRoute: 'email', splitProfile: 'wht_split' });
    expect(res.body.readiness.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['no_bank_account', 'no_invoice_email']));
  });

  it('assigns the receiving bank account only after approval, showing old and new', async () => {
    const first = await admin.post(`/api/customers/${hrId}/bank-account-requests`, { bankAccountId: pbzId, reason: 'contract' }).expect(201);
    expect((await admin.post(`/api/approvals/${first.body.id}/approve`).expect(403)).body.error.code).toBe('self_approval');
    await approve(first.body.id);
    let c = (await admin.get(`/api/customers/${hrId}`)).body;
    expect(c.receivingBankAccount.bank).toBe('PBZ');
    expect(c.ready).toBe(true);

    const change = await admin.post(`/api/customers/${hrId}/bank-account-requests`, { bankAccountId: ersteId, reason: 'customer asked' }).expect(201);
    expect(change.body.currentValue).toMatchObject({ bank: 'PBZ', iban: 'HR3523400091100123450' });
    expect(change.body.payload).toMatchObject({ bank: 'ERSTE', iban: 'HR7224020061100123456' });
    await approve(change.body.id);
    c = (await admin.get(`/api/customers/${hrId}`)).body;
    expect(c.receivingBankAccount.bank).toBe('ERSTE');
  });

  it('will not deactivate a seller account that customers still use', async () => {
    const req = await admin.post(`/api/bank-accounts/${ersteId}/deactivation-requests`, { reason: 'closing' }).expect(201);
    const res = await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(409);
    expect(res.body.error.code).toBe('account_in_use');
  });

  it('changes the split profile with an effective date and approval', async () => {
    const req = await admin.post(`/api/customers/${hrId}/split-profile-requests`, { splitProfile: 'wht_split', effectiveFrom: '2027-02-01', reason: 'customer request' }).expect(201);
    await approve(req.body.id);
    expect((await admin.get(`/api/customers/${hrId}`)).body).toMatchObject({ splitProfile: 'wht_split', splitProfileFrom: '2027-02-01' });
  });

  it('checks Slovenian VAT IDs in VIES and keeps the evidence', async () => {
    const si = await admin.post('/api/customers', { legalName: 'SLO d.o.o.', country: 'SI', vatId: 'SI 1234 5678', street: 'Slovenska 1', postalCode: '1000', city: 'Ljubljana' }).expect(201);
    expect(si.body.readiness.map((p: { code: string }) => p.code)).toContain('vies_not_valid');
    const checked = await admin.post(`/api/customers/${si.body.id}/vies-check`).expect(201);
    expect(checked.body.vies).toMatchObject({ status: 'valid', reference: 'WAPIAAAAX-123', name: 'SLO D.O.O.' });
    expect(viesCalls).toContain('SI12345678');
    const changed = await admin.patch(`/api/customers/${si.body.id}`, { vatId: 'SI87654321' }).expect(200);
    expect(changed.body.vies.status).toBe('not_checked');
  });

  it('records a readable diff of edits in the audit trail', async () => {
    await admin.patch(`/api/customers/${hrId}`, { paymentTermsDays: 30 }).expect(200);
    const history = (await admin.get(`/api/audit?entityType=customer&entityId=${hrId}`)).body;
    const update = history.find((e: { action: string }) => e.action === 'customer.updated');
    expect(update.before).toEqual({ payment_terms_days: 15 });
    expect(update.after).toEqual({ payment_terms_days: 30 });
  });
});
