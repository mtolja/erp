import { LAUNCH_RULES } from '@erp/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BounceMailbox, BounceMessage } from '../src/delivery/email/bounce-mailbox.js';
import { BOUNCE_MAILBOX } from '../src/delivery/email/bounce-mailbox.js';
import { EmailDeliveryService } from '../src/delivery/email/email-delivery.service.js';
import { LogMailTransport, MAIL_TRANSPORT, MailRejectedError } from '../src/delivery/email/mail.transport.js';
import { OutboxWorker } from '../src/delivery/outbox/outbox.worker.js';
import { Database } from '../src/infra/db/database.js';
import { customerWithContract, seedItem, type BillingFixture } from './helpers/billing.js';
import { createTestApp, signIn, type TestApp } from './helpers/app.js';
import { ownerQuery, resetDatabase, seedTenant } from './helpers/db.js';

/** A bounce mailbox in memory: tests drop DSNs in and see what the poll marked as handled. */
class FakeMailbox implements BounceMailbox {
  readonly configured = true;
  messages: (BounceMessage & { handled?: boolean })[] = [];
  async unread(limit: number) {
    return this.messages.filter((m) => !m.handled).slice(0, limit);
  }
  async markHandled(uids: number[]) {
    for (const m of this.messages) if (uids.includes(m.uid)) m.handled = true;
  }
}

const dsn = (attemptId: string, action = 'failed', status = '5.1.1') => `Delivered-To: bounces+${attemptId}@example.hr
Subject: Undelivered Mail Returned to Sender
Content-Type: multipart/report; report-type=delivery-status; boundary="B"

--B
Content-Type: message/delivery-status

Final-Recipient: rfc822; ap@example.com
Action: ${action}
Status: ${status}
Diagnostic-Code: smtp; 550 5.1.1 User unknown
--B--
`;

let t: TestApp;
let operator: Awaited<ReturnType<typeof signIn>>;
let finance: Awaited<ReturnType<typeof signIn>>;
let mail: LogMailTransport;
const mailbox = new FakeMailbox();
let worker: OutboxWorker;
const fx: BillingFixture = { tenantId: '', bankAccountId: '', item: {} };

beforeAll(async () => {
  await resetDatabase();
  fx.tenantId = (await seedTenant()).tenantId;
  t = await createTestApp(fx.tenantId, { MAIL_ALLOWED_DOMAINS: 'example.hr', MAIL_BOUNCE_ADDRESS: 'bounces@example.hr' }, [[BOUNCE_MAILBOX, mailbox]]);
  mail = t.app.get(MAIL_TRANSPORT);
  worker = t.app.get(OutboxWorker);
  operator = await signIn(t.app, 'operator@example.hr', ['billing_operator', 'billing_admin']);
  finance = await signIn(t.app, 'finance@example.hr', ['finance_approver', 'org_owner']);
  const taxManager = await signIn(t.app, 'tax@example.hr', ['tax_manager', 'treasury']);
  const bank = await taxManager.post('/api/bank-accounts/requests', { bank: 'PBZ', iban: 'HR3523400091100123450', label: 'PBZ', reason: 'setup' }).expect(201);
  await finance.post(`/api/approvals/${bank.body.id}/approve`, {}).expect(201);
  fx.bankAccountId = (await finance.get('/api/bank-accounts')).body[0].id;
  await ownerQuery(`INSERT INTO tax_rule_set (tenant_id, version, valid_from, rules, note) VALUES ($1, 1, '2026-01-01', $2, 'test')`, [fx.tenantId, JSON.stringify(LAUNCH_RULES)]);
  await seedItem(fx, 'PLAT-SUB', 'recurring', 'service', '450.00', 'month', { hr: 'Pretplata', en: 'Subscription' }, '58.29.36');
  await customerWithContract(fx, { name: 'Beta d.o.o.', country: 'RS', taxId: '100000001', lang: 'en', route: 'email', split: 'combined', number: 'UG-B', lines: [['PLAT-SUB', '1']] });
  await customerWithContract(fx, { name: 'Delta d.o.o.', country: 'BA', taxId: '4200000000001', lang: 'en', route: 'post', split: 'combined', number: 'UG-D', lines: [['PLAT-SUB', '1']] });
});

afterAll(async () => {
  await t?.close();
});

/** Issues the run for a month and returns invoice ids by customer name. */
async function issue(month: string, invoiceDate: string): Promise<Record<string, string>> {
  const runId = (await operator.post('/api/invoice-runs', { billingMonth: month, invoiceDate }).expect(201)).body.id;
  const req = await operator.post(`/api/invoice-runs/${runId}/approval-requests`, { reason: month }).expect(201);
  await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
  const run = (await operator.get(`/api/invoice-runs/${runId}`)).body;
  return Object.fromEntries(run.invoices.map((i: { customerName: string; id: string }) => [i.customerName, i.id]));
}

const attempts = async (invoiceId: string) => (await operator.get(`/api/invoices/${invoiceId}/delivery`).expect(200)).body.attempts;
const followUp = async () => (await operator.get('/api/delivery/attempts?followUp=true').expect(200)).body.attempts;
const makeDue = (topic: string) => ownerQuery(`UPDATE outbox SET available_at = now() WHERE topic = $1 AND processed_at IS NULL`, [topic]);

describe('invoice email', () => {
  let oct: Record<string, string> = {};
  let sentAttempt = '';

  it('does not send before a sender is set up, and says what to do', async () => {
    oct = await issue('2026-10', '2026-10-31');
    await worker.runOnce();
    const [a] = await attempts(oct['Beta d.o.o.']!);
    expect(a).toMatchObject({ channel: 'email', state: 'failed' });
    expect(a.error).toContain('Settings → Email');
    expect(mail.sent).toHaveLength(0);
    expect((await followUp()).map((f: { id: string }) => f.id)).toContain(a.id);
  });

  it('refuses a sender outside the allowed domains and unknown template placeholders', async () => {
    const bad = await operator.post('/api/settings/email/requests', { fromAddress: 'billing@gmail.com', fromName: 'Billing', reason: 'setup' }).expect(422);
    expect(bad.body.error.code).toBe('mail_domain_not_allowed');
    const tpl = await operator.put('/api/settings/email/templates', { language: 'en', subject: 'Invoice {{invoiceNo}}', body: 'x' }).expect(422);
    expect(tpl.body.error.code).toBe('unknown_template_variable');
    // Only billing admins and owners change settings.
    const viewer = await signIn(t.app, 'viewer@example.hr', ['billing_operator']);
    await viewer.post('/api/settings/email/requests', { fromAddress: 'billing@example.hr', fromName: 'Billing', reason: 'setup' }).expect(403);
  });

  it('sends with the stored PDF, the template text and tags that trace bounces', async () => {
    // The sender is a maker-checker change: it applies only when a second person approves.
    const req = await operator.post('/api/settings/email/requests', { fromAddress: 'billing@example.hr', fromName: 'Test Billing', replyTo: 'ar@example.hr', reason: 'Invoice sender' }).expect(201);
    expect((await operator.get('/api/settings/email').expect(200)).body.sender).toBeNull();
    await operator.post(`/api/approvals/${req.body.id}/approve`, {}).expect(403);
    await finance.post(`/api/approvals/${req.body.id}/approve`, {}).expect(201);
    expect((await operator.get('/api/settings/email').expect(200)).body.sender).toMatchObject({ fromAddress: 'billing@example.hr', replyTo: 'ar@example.hr' });
    await operator.put('/api/settings/email/templates', { language: 'en', subject: 'Invoice {{invoiceNumber}} from {{sellerName}}', body: 'Dear {{customerName}},\nplease pay {{amount}} by {{dueDate}} quoting {{paymentReference}}.' }).expect(200);
    await operator.post(`/api/invoices/${oct['Beta d.o.o.']}/email`, { reason: 'Sender now set up' }).expect(201);
    await worker.runOnce();

    const list = await attempts(oct['Beta d.o.o.']!);
    const sent = list.find((a: { state: string }) => a.state === 'sent');
    sentAttempt = sent.id;
    expect(sent).toMatchObject({ recipients: ['ap@example.com'], fromAddress: 'billing@example.hr', replyTo: 'ar@example.hr', templateVersion: 1, reason: 'Sender now set up', messageId: `<${sent.id}@example.hr>` });
    expect(sent.body).toMatch(/^Dear Beta d\.o\.o\.,\nplease pay 450\.00 EUR by \d{2}\/\d{2}\/2026 quoting HR00 /);
    // The failed first try leaves the follow-up list once the invoice is delivered.
    expect(list.find((a: { state: string }) => a.state === 'failed').resolution).toBe('Delivered later by email to ap@example.com');
    expect(await followUp()).toHaveLength(0);

    const m = mail.sent.at(-1)!;
    expect(m).toMatchObject({ to: ['ap@example.com'], from: { name: 'Test Billing', address: 'billing@example.hr' }, envelopeFrom: `bounces+${sent.id}@example.hr`, messageId: sent.messageId });
    expect(m.subject).toMatch(/^Invoice \S+ from /);
    expect(m.attachment!.content.subarray(0, 5).toString()).toBe('%PDF-');
    const docs = (await operator.get(`/api/invoices/${oct['Beta d.o.o.']}/documents`).expect(200)).body;
    expect(docs.find((d: { kind: string }) => d.kind === 'pdf').sha256).toBe(sent.attachmentSha256);
  });

  it('reads bounces from the bounce mailbox and lists the invoice for follow-up', async () => {
    mailbox.messages.push({ uid: 1, source: dsn(sentAttempt) }, { uid: 2, source: 'Subject: Out of office\n\nBack on Monday.' });
    const database = t.app.get(Database);
    await t.app.get(EmailDeliveryService).ensureBouncePollScheduled((fn) => database.withTenant(fx.tenantId, { type: 'system', id: null }, () => fn()));
    await makeDue('email.bounces');
    await worker.runOnce();

    const [f] = await followUp();
    expect(f).toMatchObject({ id: sentAttempt, state: 'bounced', bounceStatus: '5.1.1', customerName: 'Beta d.o.o.' });
    expect(f.bounceReason).toContain('User unknown');
    expect(mailbox.messages.every((m) => m.handled)).toBe(true);
    // The next poll is scheduled.
    const [{ n }] = (await ownerQuery<{ n: string }>(`SELECT count(*) n FROM outbox WHERE topic = 'email.bounces' AND processed_at IS NULL`)) as [{ n: string }];
    expect(n).toBe('1');
  });

  it('resends to a corrected address as a new attempt and clears the follow-up', async () => {
    await operator.post(`/api/invoices/${oct['Beta d.o.o.']}/email`, { reason: 'Address corrected', recipients: ['racuni@beta.rs'] }).expect(201);
    await worker.runOnce();
    expect(mail.sent.at(-1)!.to).toEqual(['racuni@beta.rs']);
    expect(await followUp()).toHaveLength(0);
    expect((await attempts(oct['Beta d.o.o.']!)).map((a: { state: string }) => a.state).sort()).toEqual(['bounced', 'failed', 'sent']);
  });

  it('records a permanent refusal without retrying, and retries an outage with the same message', async () => {
    mail.failNext(new MailRejectedError('550 5.7.1 Relaying denied', 550));
    await operator.post(`/api/invoices/${oct['Beta d.o.o.']}/email`, { reason: 'Copy' }).expect(201);
    await worker.runOnce();
    const refused = (await followUp())[0];
    expect(refused).toMatchObject({ state: 'failed', error: '550 5.7.1 Relaying denied' });
    await operator.post(`/api/delivery/attempts/${refused.id}/resolve`, { resolution: 'Relay fixed, sent again' }).expect(201);

    const before = mail.sent.length;
    mail.failNext(new Error('connect ETIMEDOUT'));
    await operator.post(`/api/invoices/${oct['Beta d.o.o.']}/email`, { reason: 'Copy 2' }).expect(201);
    await worker.runOnce();
    const queued = (await attempts(oct['Beta d.o.o.']!)).find((a: { reason: string }) => a.reason === 'Copy 2');
    expect(queued.state).toBe('queued');
    await makeDue('email.send');
    await worker.runOnce();
    const done = (await attempts(oct['Beta d.o.o.']!)).filter((a: { reason: string }) => a.reason === 'Copy 2');
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ id: queued.id, state: 'sent' });
    expect(mail.sent.length).toBe(before + 1);
    expect(mail.sent.at(-1)!.messageId).toBe(queued.messageId);
  });

  it('never rewrites what was sent', async () => {
    await expect(ownerQuery(`UPDATE delivery_attempt SET subject = 'changed' WHERE id = $1`, [sentAttempt])).rejects.toThrow(/immutable/);
    await expect(ownerQuery(`DELETE FROM delivery_attempt WHERE id = $1`, [sentAttempt])).rejects.toThrow();
  });
});

describe('post on request', () => {
  it('queues post-route invoices for printing; printed counts as posted', async () => {
    const invoiceId = (await ownerQuery<{ id: string }>(`SELECT i.id FROM invoice i JOIN customer c ON c.id = i.customer_id WHERE c.legal_name = 'Delta d.o.o.' AND i.status = 'issued'`))[0]!.id;
    const queue = (await operator.get('/api/delivery/attempts?state=to_print').expect(200)).body.attempts;
    const item = queue.find((a: { invoiceId: string }) => a.invoiceId === invoiceId);
    expect(item).toMatchObject({ channel: 'post', customerName: 'Delta d.o.o.' });
    await operator.post(`/api/delivery/attempts/${item.id}/printed`).expect(201);
    expect((await attempts(invoiceId!))[0]).toMatchObject({ state: 'printed' });
    expect((await operator.post(`/api/delivery/attempts/${item.id}/printed`).expect(409)).body.error.code).toBe('not_to_print');
  });

  it('sends a bounced email invoice by post instead', async () => {
    const beta = (await ownerQuery<{ id: string }>(`SELECT i.id FROM invoice i JOIN customer c ON c.id = i.customer_id WHERE c.legal_name = 'Beta d.o.o.'`))[0]!.id;
    const { body } = await operator.post(`/api/invoices/${beta}/post`, { reason: 'Customer asked for paper' }).expect(201);
    await operator.post(`/api/delivery/attempts/${body.id}/printed`).expect(201);
    const audit = await ownerQuery<{ action: string }>(`SELECT action FROM audit_event WHERE entity_id = $1 ORDER BY id`, [beta]);
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['email.not_sent', 'email.sent', 'email.bounced', 'email.refused', 'delivery.resolved', 'post.queued', 'post.printed']));
  });
});
