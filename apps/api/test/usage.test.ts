import { LAUNCH_RULES } from '@erp/domain';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerWithContract, seedItem, type BillingFixture } from './helpers/billing.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';

let t: TestApp;
let admin: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let apiKey = '';
const fx: BillingFixture = { tenantId: '', bankAccountId: '', item: {} };
let vaasMeterId = '';
let contractId = '';

const usage = (path: string, body: object, key = apiKey) => request(t.app.getHttpServer()).post(`/api/v1/usage/${path}`).set('authorization', `Bearer ${key}`).send(body);
const event = (eventId: string, extra: Record<string, unknown> = {}) => ({ eventId, accountId: 'BA-UG-V', meterCode: 'vaas.requests', occurredAt: '2026-11-10T09:00:00Z', quantity: '100', unit: 'C62', dimensions: { ai_service: 'sentiment' }, ...extra });

beforeAll(async () => {
  await resetDatabase();
  fx.tenantId = (await seedTenant()).tenantId;
  t = await createTestApp(fx.tenantId);
  admin = await signIn(t.app, 'admin@example.hr', ['billing_admin', 'billing_operator']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver', 'org_owner']);
  const tax = await signIn(t.app, 'tax@example.hr', ['tax_manager', 'treasury']);
  const bank = await tax.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR3523400091100123450', label: 'PBZ', reason: 'setup' }).expect(201);
  await finance.post(`/api/approvals/${bank.body.id}/approve`, {}).expect(201);
  fx.bankAccountId = (await finance.get('/api/bank-accounts')).body[0].id;
  await ownerQuery(`INSERT INTO tax_rule_set (tenant_id, version, valid_from, rules, note) VALUES ($1, 1, '2026-01-01', $2, 'test')`, [fx.tenantId, JSON.stringify(LAUNCH_RULES)]);
  await seedItem(fx, 'PLAT-SUB', 'recurring', 'service', '400.00', 'month', { hr: 'Pretplata', en: 'Subscription' }, '58.29.36');
  await seedItem(fx, 'VAAS-SENT', 'usage', 'service', '0.05', null, { hr: 'VaaS analiza sentimenta', en: 'VaaS sentiment' }, '58.29.36');
  await seedItem(fx, 'VAAS-SUMM', 'usage', 'service', '0.10', null, { hr: 'VaaS sažetak', en: 'VaaS summary' }, '58.29.36');
  await seedItem(fx, 'STORAGE', 'usage', 'service', '0.50', null, { hr: 'Pohrana', en: 'Storage' }, '63.10.13');
  await customerWithContract(fx, { name: 'Vega d.o.o.', country: 'RS', taxId: '100000001', lang: 'en', route: 'email', split: 'combined', number: 'UG-V', lines: [['PLAT-SUB', '1']] });
  contractId = (await ownerQuery<{ id: string }>(`SELECT id FROM contract WHERE number = 'UG-V'`))[0]!.id;
});

afterAll(async () => {
  await t?.close();
});

describe('meters and API keys', () => {
  it('sets up the VaaS meter priced per AI service and a storage snapshot meter', async () => {
    const vaas = await admin.post('/api/usage/meters', { code: 'vaas.requests', name: 'VaaS requests', unitCode: 'C62', mode: 'event', aggregation: 'sum', dimensions: ['ai_service', 'channel'], priceDimension: 'ai_service' }).expect(201);
    vaasMeterId = vaas.body.id;
    await admin.post(`/api/usage/meters/${vaasMeterId}/items`, { dimensionValue: 'sentiment', itemId: fx.item['VAAS-SENT'] }).expect(201);
    const storage = await admin.post('/api/usage/meters', { code: 'storage.gb', name: 'Storage', unitCode: 'C62', mode: 'snapshot', aggregation: 'daily_average', lateAfterDays: 60 }).expect(201);
    await admin.post(`/api/usage/meters/${storage.body.id}/items`, { itemId: fx.item['STORAGE'] }).expect(201);
    // An event meter cannot take a peak, and a recurring item cannot be metered.
    const bad = await admin.post('/api/usage/meters', { code: 'bad.meter', name: 'x', unitCode: 'C62', mode: 'event', aggregation: 'max' }).expect(422);
    expect(bad.body.error.code).toBe('aggregation_mismatch');
    const wrong = await admin.post(`/api/usage/meters/${vaasMeterId}/items`, { dimensionValue: 'x', itemId: fx.item['PLAT-SUB'] }).expect(422);
    expect(wrong.body.error.code).toBe('wrong_charge_type');
  });

  it('issues a key once and refuses unknown or malformed keys', async () => {
    const created = await admin.post('/api/usage/api-clients', { name: 'CCaaS production', source: 'ccaas-prod' }).expect(201);
    apiKey = created.body.apiKey;
    expect(apiKey).toMatch(/^erp_[a-z0-9]{12}_/);
    const list = (await admin.get('/api/usage/api-clients').expect(200)).body;
    expect(JSON.stringify(list)).not.toContain(apiKey.split('_')[2]);
    const r = await usage('events', { records: [event('x')] }, 'erp_aaaaaaaaaaaa_' + 'A'.repeat(43)).expect(401);
    expect(r.body.error.code).toBe('invalid_api_key');
    await usage('events', { records: [event('x')] }, 'nonsense').expect(401);
    // Owners may set up keys too; an operator may not.
    await finance.post('/api/usage/api-clients', { name: 'Spare', source: 'spare-source' }).expect(201);
  });
});

describe('usage API', () => {
  it('accepts events, answers replays with the original result and refuses a reused event id', async () => {
    const r = (await usage('events', { records: [event('e-1'), event('e-2', { quantity: 50, occurredAt: '2026-11-12T23:30:00Z' })] }).expect(200)).body;
    expect(r.summary).toMatchObject({ accepted: 2, rejected: 0 });
    const replay = (await usage('events', { records: [event('e-1')] }).expect(200)).body;
    expect(replay.results[0]).toMatchObject({ status: 'duplicate', originalStatus: 'accepted' });
    const reused = (await usage('events', { records: [event('e-1', { quantity: '999' })] }).expect(200)).body;
    expect(reused.results[0]).toMatchObject({ status: 'rejected', errors: [{ code: 'event_id_reused' }] });
    // Zagreb day: 23:30 UTC on 12 Nov is 13 Nov in Zagreb.
    const [row] = await ownerQuery<{ usage_day: string }>(`SELECT usage_day::text FROM usage_record WHERE event_id = 'e-2'`);
    expect(row!.usage_day).toBe('2026-11-13');
  });

  it('returns an actionable error per record and stores nothing on a dry run', async () => {
    const r = (
      await usage('events?dryRun=true', {
        records: [
          event('d-1', { meterCode: 'nope' }),
          event('d-2', { unit: 'MIN' }),
          event('d-3', { accountId: 'BA-UNKNOWN' }),
          event('d-4', { dimensions: {} }),
          event('d-5', { dimensions: { ai_service: 'sentiment', colour: 'red' } }),
          event('d-6', { quantity: '-5' }),
          { eventId: 'd-7', quantity: 'many' },
          event('d-8'),
        ],
      }).expect(200)
    ).body;
    expect(r.dryRun).toBe(true);
    expect(r.results.map((x: { errors: { code: string }[] }) => x.errors[0]?.code ?? 'ok')).toEqual(['meter_unknown', 'unit_mismatch', 'account_unknown', 'dimension_missing', 'dimension_not_allowed', 'negative_quantity', 'invalid_schema', 'ok']);
    expect(r.results[7].status).toBe('accepted');
    const [n] = await ownerQuery<{ n: string }>(`SELECT count(*) AS n FROM usage_record WHERE event_id LIKE 'd-%'`);
    expect(n!.n).toBe('0');
  });

  it('rejects an AI service that is not priced yet, and accepts it on replay once it is mapped', async () => {
    const r = (await usage('events', { records: [event('s-1', { dimensions: { ai_service: 'summary' }, quantity: '30' })] }).expect(200)).body;
    expect(r.results[0]).toMatchObject({ status: 'rejected', errors: [{ code: 'item_unmapped' }] });
    await admin.post(`/api/usage/meters/${vaasMeterId}/items`, { dimensionValue: 'summary', itemId: fx.item['VAAS-SUMM'] }).expect(201);
    const replay = await admin.post(`/api/usage/records/${r.results[0].recordId}/replay`).expect(201);
    expect(replay.body).toMatchObject({ status: 'accepted', errors: [] });
    const status = (await request(t.app.getHttpServer()).get('/api/v1/usage/records/s-1').set('authorization', `Bearer ${apiKey}`).expect(200)).body;
    expect(status.status).toBe('accepted');
  });

  it('takes a reversal up to what is left of the original', async () => {
    const r = (await usage('events', { records: [event('r-1', { quantity: '-30', reversesEventId: 'e-1' }), event('r-2', { quantity: '-80', reversesEventId: 'e-1' })] }).expect(200)).body;
    expect(r.results[0].status).toBe('accepted');
    expect(r.results[1]).toMatchObject({ status: 'rejected', errors: [{ code: 'reversal_exceeds' }] });
  });

  it('quarantines usage older than the meter window, and a person releases it', async () => {
    const r = (await usage('events', { records: [event('late-1', { occurredAt: '2026-09-20T10:00:00Z', quantity: '20' })] }).expect(200)).body;
    expect(r.results[0]).toMatchObject({ status: 'quarantined', errors: [{ code: 'late_arrival' }] });
    const q = (await admin.get('/api/usage/records?state=quarantined').expect(200)).body;
    expect(q).toHaveLength(1);
    await admin.post(`/api/usage/records/${q[0].id}/release`, { reason: 'Outage on the source; confirmed with the customer' }).expect(201);
  });

  it('takes snapshots on their own endpoint only', async () => {
    const snap = (d: string, q: string, id: string) => ({ eventId: id, accountId: 'BA-UG-V', meterCode: 'storage.gb', effectiveFrom: d, quantity: q, unit: 'C62' });
    const r = (await usage('snapshots', { records: [snap('2026-10-25T00:00:00Z', '100', 'g-1'), snap('2026-11-16T08:00:00Z', '160', 'g-2')] }).expect(200)).body;
    // The 25 Oct snapshot sets the level on 1 Nov (the storage meter allows 60 days of delay).
    expect(r.results.map((x: { status: string }) => x.status)).toEqual(['accepted', 'accepted']);
    const wrong = (await usage('events', { records: [{ ...event('g-3'), meterCode: 'storage.gb', dimensions: undefined }] }).expect(200)).body;
    expect(wrong.results[0].errors[0].code).toBe('wrong_endpoint');
  });

  it('limits a key to its meters and stops a revoked key', async () => {
    const limited = (await admin.post('/api/usage/api-clients', { name: 'Storage agent', source: 'storage-agent', allowedMeters: ['storage.gb'] }).expect(201)).body;
    const r = (await usage('events', { records: [event('l-1')] }, limited.apiKey).expect(200)).body;
    expect(r.results[0].errors[0].code).toBe('meter_not_allowed');
    await admin.post(`/api/usage/api-clients/${limited.client.id}/revoke`, { reason: 'Agent decommissioned' }).expect(201);
    await usage('events', { records: [event('l-2')] }, limited.apiKey).expect(401);
  });
});

describe('usage on the invoice', () => {
  let runId = '';

  it('adds usage lines to the contract through an approved amendment, with a tiered catalogue price', async () => {
    // Tiers for sentiment: first 1,000 at 0.05, then 0.03.
    const price = await admin.post(`/api/catalog/items/${fx.item['VAAS-SENT']}/price-requests`, { currency: 'EUR', unitPrice: '0.05', validFrom: '2026-11-01', reason: 'Volume tiers', tiers: [{ upTo: '1000', unitPrice: '0.05' }, { upTo: null, unitPrice: '0.03' }] });
    expect(price.status).toBe(201);
    await finance.post(`/api/approvals/${price.body.id}/approve`, {}).expect(201);
    const amend = await admin
      .post(`/api/contracts/${contractId}/amendment-requests`, {
        reason: 'VaaS added to the plan',
        changes: [
          { op: 'add_usage', itemId: fx.item['VAAS-SENT'], includedQuantity: '100', startDate: '2026-09-01' },
          { op: 'add_usage', itemId: fx.item['VAAS-SUMM'], startDate: '2026-11-01', minimumCharge: '5.00' },
          { op: 'add_usage', itemId: fx.item['STORAGE'], startDate: '2026-11-01' },
        ],
      })
      .expect(201);
    await finance.post(`/api/approvals/${amend.body.id}/approve`, {}).expect(201);
    const detail = (await admin.get(`/api/contracts/${contractId}`).expect(200)).body;
    expect(detail.usageLines).toHaveLength(3);
  });

  it('rates usage on the run preview: allowance, tiers, minimum charge and snapshot average', async () => {
    // Enough sentiment requests to reach the second tier.
    await usage('events', { records: [event('big-1', { quantity: '1200', occurredAt: '2026-11-20T10:00:00Z' })] }).expect(200);
    runId = (await admin.post('/api/invoice-runs', { billingMonth: '2026-11', invoiceDate: '2026-11-30' }).expect(201)).body.id;
    const run = (await admin.get(`/api/invoice-runs/${runId}`).expect(200)).body;
    const invoice = (await admin.get(`/api/invoices/${run.invoices[0].id}`).expect(200)).body;
    const usageLines = invoice.lines.filter((l: { itemCode: string }) => l.itemCode !== 'PLAT-SUB');
    const view = usageLines.map((l: { itemCode: string; quantity: string; netAmount: string }) => [l.itemCode, l.netAmount]);
    // Sentiment: 100 + 50 + 1200 + 20 (released late record) - 30 (reversal) = 1340; 100 included;
    // 1240 billable = 1000 × 0.05 + 240 × 0.03 = 50.00 + 7.20.
    // Summary: 30 × 0.10 = 3.00, topped up to the 5.00 minimum.
    // Storage: 100 GB until 15 Nov, 160 GB from 16 Nov = (15×100 + 15×160) / 30 = 130 × 0.50 = 65.00.
    expect(view).toEqual([
      ['VAAS-SENT', '50.00'],
      ['VAAS-SENT', '7.20'],
      ['VAAS-SUMM', '3.00'],
      ['VAAS-SUMM', '2.00'],
      ['STORAGE', '65.00'],
    ]);
    expect(usageLines[0].explanation).toContain('1340 measured; 100 of 100 included in the plan; tier 1 (1–1000): 1000 × 0.05 (5 records, 1 from earlier months)');
    expect(usageLines[3].explanation).toContain('minimum charge 5.00');
  });

  it('marks the records billed when the invoice is issued, and quarantines later usage for that month', async () => {
    const req = await admin.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: 'November' });
    expect(req.status).toBe(201);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    const [billed] = await ownerQuery<{ n: string }>(`SELECT count(*) AS n FROM usage_record WHERE billed_at IS NOT NULL`);
    expect(Number(billed!.n)).toBe(8); // 5 sentiment, 1 summary, 2 storage snapshots
    const records = (await admin.get('/api/usage/records?eventId=big-1').expect(200)).body;
    expect(records[0].invoiceNumber).toBeTruthy();
    const late = (await usage('events', { records: [event('after-1', { occurredAt: '2026-11-28T10:00:00Z' })] }).expect(200)).body;
    expect(late.results[0]).toMatchObject({ status: 'quarantined', errors: [{ code: 'period_invoiced' }] });
    // A billed record can never change.
    await expect(ownerQuery(`UPDATE usage_record SET external_reference = 'x' WHERE event_id = 'big-1'`)).rejects.toThrow(/already invoiced/);
  });

  it('reports received, billed and unbilled quantity per source, meter and month', async () => {
    const rows = (await admin.get('/api/usage/reconciliation').expect(200)).body;
    const nov = rows.find((r: { meterCode: string; month: string }) => r.meterCode === 'vaas.requests' && r.month === '2026-11');
    expect(nov).toMatchObject({ source: 'ccaas-prod', quarantined: 1 });
    expect(Number(nov.billedQuantity)).toBeGreaterThan(0);
  });
});
