import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { sql, type Selectable, type Updateable } from 'kysely';
import { AuditService } from '../../audit/audit.service.js';
import { ConflictError, NotFoundError } from '../../common/errors.js';
import { DocumentsService } from '../../documents/documents.service.js';
import { formatDate, formatMoney, type DocLanguage } from '../../documents/labels.js';
import { APP_CONFIG, type AppConfig } from '../../infra/config/config.js';
import { ctx } from '../../infra/db/context.js';
import type { DeliveryAttemptTable, DeliveryState } from '../../infra/db/schema.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { OutboxWorker, PermanentFailure, type InTransaction, type OutboxJob } from '../outbox/outbox.worker.js';
import { BOUNCE_MAILBOX, type BounceMailbox } from './bounce-mailbox.js';
import { parseBounce, type ParsedBounce } from './bounce-parser.js';
import { EmailSettingsService } from './email-settings.service.js';
import { documentName, renderSubject, renderTemplate, type TemplateValues } from './email-template.js';
import { MAIL_TRANSPORT, MailRejectedError, type MailTransport, type OutgoingMail } from './mail.transport.js';

type Attempt = Selectable<DeliveryAttemptTable>;

/** What a resend or a first send may carry in its outbox payload. */
interface EmailJobPayload {
  number?: string;
  reason?: string;
  requestedBy?: string;
  /** A person typed other addresses for this one send (customer contacts stay unchanged). */
  recipients?: string[];
}

/** States that need a person (the follow-up list). A queued email older than this is stuck. */
const UNDELIVERED: DeliveryState[] = ['failed', 'bounced', 'delayed'];
const STUCK_AFTER = '1 hour';
/** How often the bounce mailbox is read, and how many messages per read. */
const BOUNCE_POLL_MS = 15 * 60_000;
const BOUNCE_BATCH = 100;

/**
 * Invoice delivery by email and by post (spec §5.3 v2, Phase 1):
 *  - email: one delivery_attempt per send, holding exactly what was sent (recipients, text, PDF hash);
 *  - bounces: read from the bounce mailbox (IMAP) or marked by hand; undelivered invoices land on a
 *    follow-up list until someone resends, posts or resolves them;
 *  - post: a print queue; "printed" counts as posted (decided 7 Dec 2026).
 * Email is not a legal register like MER, so a crash between "sent" and saving it may, rarely,
 * send a second copy with the same Message-ID; it never loses one.
 */
@Injectable()
export class EmailDeliveryService implements OnModuleInit {
  private readonly log = new Logger(EmailDeliveryService.name);

  constructor(
    @Inject(MAIL_TRANSPORT) private readonly transport: MailTransport,
    @Inject(BOUNCE_MAILBOX) private readonly mailbox: BounceMailbox,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: EmailSettingsService,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly worker: OutboxWorker,
  ) {}

  onModuleInit(): void {
    this.worker.register('email.send', (job, tx) => this.sendEmail(job, tx));
    this.worker.register('post.print', (job, tx) => this.queuePrint(job, tx));
    this.worker.register('email.bounces', (job, tx) => this.pollBounces(job, tx));
    this.log.log({ msg: 'email delivery ready', mailMode: this.transport.mode, bounceMailbox: this.mailbox.configured });
  }

  get mode(): string {
    return this.transport.mode;
  }

  // ---------------------------------------------------------------- email

  async sendEmail(job: OutboxJob, tx: InTransaction): Promise<void> {
    const prepared = await tx(() => this.prepareEmail(job));
    if (!prepared) return;
    const { attempt, mail } = prepared;
    let result;
    try {
      result = await this.transport.send(mail);
    } catch (e) {
      if (!(e instanceof MailRejectedError)) throw e; // outage or 4xx: the worker retries with the same attempt
      await tx(async () => {
        await this.update(attempt.id, { state: 'failed', error: e.message.slice(0, 2000), provider_response: e.responseCode ? String(e.responseCode) : null });
        await this.audit.record({ action: 'email.refused', entityType: 'invoice', entityId: attempt.invoice_id, after: { attemptId: attempt.id, error: e.message } });
      });
      this.log.warn({ msg: 'mail server refused invoice email', attemptId: attempt.id, invoiceId: attempt.invoice_id, error: e.message });
      return;
    }
    await tx(async () => {
      const refused = result.rejected.length ? `Mail server refused: ${result.rejected.join(', ')}` : null;
      await this.update(attempt.id, { state: 'sent', sent_at: new Date(), provider_response: result.response.slice(0, 2000), error: refused });
      await this.resolveEarlier(attempt);
      await this.audit.record({ action: 'email.sent', entityType: 'invoice', entityId: attempt.invoice_id, after: { attemptId: attempt.id, to: mail.to, messageId: mail.messageId, refused: result.rejected } });
    });
    this.log.log({ msg: 'invoice email sent', attemptId: attempt.id, invoiceId: attempt.invoice_id, to: mail.to, mode: this.transport.mode });
  }

  /**
   * Writes the attempt with its final text before anything is sent. A retry of the same job reuses
   * it (outbox_job_id is unique), so retries never change what the customer receives.
   */
  private async prepareEmail(job: OutboxJob): Promise<{ attempt: Attempt; mail: OutgoingMail } | null> {
    const { trx, tenantId } = ctx();
    const existing = await trx.selectFrom('delivery_attempt').selectAll().where('outbox_job_id', '=', job.id).executeTakeFirst();
    if (existing && existing.state !== 'queued') return null; // already sent or refused
    const sender = await this.settings.settings();
    if (existing) return { attempt: existing, mail: await this.mailFor(existing, sender?.bcc ?? null) };

    const payload = job.payload as EmailJobPayload;
    const inv = await trx
      .selectFrom('invoice')
      .innerJoin('customer', 'customer.id', 'invoice.customer_id')
      .select(['invoice.id', 'invoice.status', 'invoice.document_type', 'invoice.number', 'invoice.language', 'invoice.invoice_date', 'invoice.due_date', 'invoice.service_period_start', 'invoice.service_period_end', 'invoice.grand_total', 'invoice.currency', 'invoice.payment_reference', 'invoice.payment_reference_model', 'invoice.customer_id', 'customer.legal_name'])
      .where('invoice.id', '=', job.aggregateId)
      .executeTakeFirst();
    if (!inv || inv.status !== 'issued') throw new PermanentFailure(`Invoice ${job.aggregateId} is not issued; only issued invoices are emailed`);

    const recipients = payload.recipients ?? (await trx.selectFrom('customer_contact').select('email').where('customer_id', '=', inv.customer_id).where('receives_invoices', '=', true).where('email', 'is not', null).orderBy('name').execute()).map((r) => r.email!);
    const base = { id: randomUUID(), tenant_id: tenantId, invoice_id: inv.id, channel: 'email' as const, outbox_job_id: job.id, reason: payload.reason ?? null, requested_by: payload.requestedBy ?? null };

    const problem = !sender ? 'No email sender is set up: fill in Settings → Email (From address and name), then resend.' : !recipients.length ? 'The customer has no contact that receives invoices: add one on the customer, then resend.' : null;
    if (problem || !sender) {
      await trx.insertInto('delivery_attempt').values({ ...base, state: 'failed', recipients: JSON.stringify(recipients), error: problem }).execute();
      await this.audit.record({ action: 'email.not_sent', entityType: 'invoice', entityId: inv.id, after: { attemptId: base.id, error: problem } });
      this.log.warn({ msg: 'invoice email not sent', invoiceId: inv.id, number: inv.number, error: problem });
      return null;
    }

    const template = await this.settings.template(inv.language);
    const lang = (template.language === 'hr' ? 'hr' : 'en') as DocLanguage;
    const seller = await trx.selectFrom('legal_entity').select('name').executeTakeFirstOrThrow();
    const values: TemplateValues = {
      documentName: documentName(inv.document_type, lang),
      invoiceNumber: inv.number ?? '',
      invoiceDate: formatDate(inv.invoice_date, lang),
      dueDate: formatDate(inv.due_date, lang),
      amount: formatMoney(inv.grand_total, inv.currency, lang),
      paymentReference: [inv.payment_reference_model, inv.payment_reference].filter(Boolean).join(' '), // as printed: HR00 26-11-2
      servicePeriod: `${formatDate(inv.service_period_start, lang)} – ${formatDate(inv.service_period_end, lang)}`,
      customerName: inv.legal_name,
      sellerName: seller.name,
    };
    const pdf = await this.documents.invoicePdf(inv.id); // the stored original, created now if never downloaded
    const attempt = await trx
      .insertInto('delivery_attempt')
      .values({
        ...base,
        state: 'queued',
        recipients: JSON.stringify(recipients),
        from_address: sender.fromAddress,
        reply_to: sender.replyTo,
        subject: renderSubject(template.subject, values),
        body: renderTemplate(template.body, values),
        template_version: template.version,
        attachment_sha256: pdf.artifact!.sha256,
        message_id: `<${base.id}@${sender.fromAddress.split('@')[1]}>`,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return { attempt, mail: this.buildMail(attempt, sender.fromName, sender.bcc, pdf.bytes, pdf.fileName) };
  }

  private async mailFor(attempt: Attempt, bcc: string | null): Promise<OutgoingMail> {
    const pdf = await this.documents.invoicePdf(attempt.invoice_id);
    if (pdf.artifact?.sha256 !== attempt.attachment_sha256) throw new PermanentFailure(`Stored PDF of invoice ${attempt.invoice_id} differs from the one prepared for attempt ${attempt.id}`);
    const sender = await this.settings.settings();
    return this.buildMail(attempt, sender?.fromName ?? attempt.from_address!, bcc, pdf.bytes, pdf.fileName);
  }

  private buildMail(a: Attempt, fromName: string, bcc: string | null, pdf: Buffer, fileName: string): OutgoingMail {
    const bounce = this.config.MAIL_BOUNCE_ADDRESS;
    const [local, domain] = bounce ? bounce.split('@') : [];
    return {
      from: { name: fromName, address: a.from_address! },
      replyTo: a.reply_to,
      to: a.recipients as string[],
      bcc,
      subject: a.subject!,
      text: a.body!,
      messageId: a.message_id!,
      envelopeFrom: bounce ? `${local}+${a.id}@${domain}` : null,
      attachment: { filename: fileName, content: pdf, contentType: 'application/pdf' },
    };
  }

  /** Send the invoice by email again, as a new attempt (after a bounce, or a copy on request). */
  async resend(invoiceId: string, input: { reason: string; recipients?: string[] }): Promise<{ queued: true }> {
    const c = ctx();
    const inv = await c.trx.selectFrom('invoice').select(['status', 'number']).where('id', '=', invoiceId).executeTakeFirst();
    if (!inv) throw new NotFoundError('Invoice', invoiceId);
    if (inv.status !== 'issued') throw new ConflictError('Only issued invoices can be emailed', 'not_issued');
    const payload: EmailJobPayload = { number: inv.number ?? undefined, reason: input.reason, requestedBy: c.actor.type === 'user' ? c.actor.id : undefined, recipients: input.recipients };
    await this.outbox.enqueue('email.send', { type: 'invoice', id: invoiceId }, payload as Record<string, unknown>);
    await this.audit.record({ action: 'email.resend_requested', entityType: 'invoice', entityId: invoiceId, after: { recipients: input.recipients ?? 'invoice contacts' }, metadata: { reason: input.reason } });
    return { queued: true };
  }

  /** A person read a bounce themselves (no bounce mailbox, or a reply like "this person left"). */
  async markBounced(attemptId: string, reason: string): Promise<void> {
    const a = await this.attempt(attemptId);
    if (a.channel !== 'email' || !['sent', 'delayed'].includes(a.state)) throw new ConflictError(`Only a sent email can bounce (this attempt is ${a.channel}, ${a.state})`, 'not_sent');
    await this.update(a.id, { state: 'bounced', bounce_reason: reason });
    await this.audit.record({ action: 'email.bounced', entityType: 'invoice', entityId: a.invoice_id, before: { state: a.state }, after: { attemptId: a.id, state: 'bounced', reason, source: 'manual' } });
  }

  // ---------------------------------------------------------------- bounces

  /** Applies one parsed bounce. Returns what happened, for the poll summary. */
  async applyBounce(b: ParsedBounce): Promise<'applied' | 'unknown' | 'ignored'> {
    if (!b.attemptId) return 'unknown';
    const a = await ctx().trx.selectFrom('delivery_attempt').selectAll().where('id', '=', b.attemptId).executeTakeFirst();
    if (!a) return 'unknown';
    // A "delayed" notice after the final "failed" one must not undo it; neither changes a resolved attempt.
    const next: DeliveryState | null = b.action === 'failed' ? (['sent', 'delayed'].includes(a.state) ? 'bounced' : null) : a.state === 'sent' ? 'delayed' : null;
    if (!next || a.resolved_at) return 'ignored';
    await this.update(a.id, { state: next, bounce_status: b.status, bounce_reason: [b.recipient, b.diagnostic].filter(Boolean).join(': ') || null });
    await this.audit.record({ action: next === 'bounced' ? 'email.bounced' : 'email.delayed', entityType: 'invoice', entityId: a.invoice_id, before: { state: a.state }, after: { attemptId: a.id, state: next, status: b.status, recipient: b.recipient, diagnostic: b.diagnostic, source: 'bounce_mailbox' } });
    this.log.warn({ msg: next === 'bounced' ? 'invoice email bounced' : 'invoice email delayed', attemptId: a.id, invoiceId: a.invoice_id, status: b.status, recipient: b.recipient });
    return 'applied';
  }

  /** Reads the bounce mailbox (every 15 minutes, through the outbox so only one worker does it). */
  private async pollBounces(job: OutboxJob, tx: InTransaction): Promise<void> {
    if (!this.mailbox.configured) return;
    const messages = await this.mailbox.unread(BOUNCE_BATCH);
    const summary = { applied: 0, unknown: 0, ignored: 0, notBounce: 0 };
    for (const m of messages) {
      const parsed = parseBounce(m.source, this.config.MAIL_ALLOWED_DOMAINS);
      if (!parsed) {
        summary.notBounce++; // auto-replies and people writing back: left in the mailbox for a person
        continue;
      }
      summary[await tx(() => this.applyBounce(parsed))]++;
      if (!parsed.attemptId) this.log.warn({ msg: 'bounce without our tag; check the bounce mailbox', uid: m.uid, recipient: parsed.recipient });
    }
    await this.mailbox.markHandled(messages.map((m) => m.uid));
    if (messages.length) this.log.log({ msg: 'bounce mailbox read', messages: messages.length, ...summary });
    if (!job.payload.manual) await tx(() => this.outbox.enqueue('email.bounces', { type: 'tenant', id: job.aggregateId }, {}, BOUNCE_POLL_MS));
  }

  /** Called when the worker starts: keep exactly one bounce poll scheduled when a mailbox is configured. */
  async ensureBouncePollScheduled(tx: InTransaction): Promise<void> {
    if (!this.mailbox.configured) return;
    await tx(async () => {
      const { tenantId } = ctx();
      if (!(await this.outbox.hasPending('email.bounces', tenantId))) await this.outbox.enqueue('email.bounces', { type: 'tenant', id: tenantId }, {}, 60_000);
    });
  }

  // ---------------------------------------------------------------- post

  /** Customers on the post route: the invoice joins the print queue. */
  private async queuePrint(job: OutboxJob, tx: InTransaction): Promise<void> {
    await tx(async () => {
      const { trx, tenantId } = ctx();
      const inv = await trx.selectFrom('invoice').select(['status', 'number']).where('id', '=', job.aggregateId).executeTakeFirst();
      if (!inv || inv.status !== 'issued') throw new PermanentFailure(`Invoice ${job.aggregateId} is not issued`);
      const pdf = await this.documents.invoicePdf(job.aggregateId);
      const row = await trx
        .insertInto('delivery_attempt')
        .values({ tenant_id: tenantId, invoice_id: job.aggregateId, channel: 'post', state: 'to_print', outbox_job_id: job.id, attachment_sha256: pdf.artifact!.sha256 })
        .onConflict((oc) => oc.column('outbox_job_id').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (row) await this.audit.record({ action: 'post.queued', entityType: 'invoice', entityId: job.aggregateId, after: { attemptId: row.id } });
    });
  }

  /** Send by post instead (e.g. after a bounce): adds the invoice to the print queue. */
  async sendByPost(invoiceId: string, reason: string): Promise<{ id: string }> {
    const c = ctx();
    const inv = await c.trx.selectFrom('invoice').select('status').where('id', '=', invoiceId).executeTakeFirst();
    if (!inv) throw new NotFoundError('Invoice', invoiceId);
    if (inv.status !== 'issued') throw new ConflictError('Only issued invoices can be posted', 'not_issued');
    const pdf = await this.documents.invoicePdf(invoiceId);
    const row = await c.trx
      .insertInto('delivery_attempt')
      .values({ tenant_id: c.tenantId, invoice_id: invoiceId, channel: 'post', state: 'to_print', attachment_sha256: pdf.artifact!.sha256, reason, requested_by: c.actor.type === 'user' ? c.actor.id : null })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'post.queued', entityType: 'invoice', entityId: invoiceId, after: { attemptId: row.id }, metadata: { reason } });
    return row;
  }

  /** Printed and put in the post: counts as delivered (decided 7 Dec 2026). */
  async markPrinted(attemptId: string): Promise<void> {
    const c = ctx();
    const a = await this.attempt(attemptId);
    if (a.state !== 'to_print') throw new ConflictError(`This attempt is not waiting to be printed (now: ${a.state})`, 'not_to_print');
    await this.update(a.id, { state: 'printed', printed_at: new Date(), printed_by: c.actor.type === 'user' ? c.actor.id : null });
    await this.resolveEarlier(a);
    await this.audit.record({ action: 'post.printed', entityType: 'invoice', entityId: a.invoice_id, before: { state: a.state }, after: { attemptId: a.id, state: 'printed' } });
  }

  // ---------------------------------------------------------------- follow-up

  /** Close an undelivered attempt without sending again, e.g. "customer confirmed receipt by phone". */
  async resolve(attemptId: string, resolution: string): Promise<void> {
    const c = ctx();
    const a = await this.attempt(attemptId);
    if (a.resolved_at) throw new ConflictError('Already resolved', 'already_resolved');
    if (!UNDELIVERED.includes(a.state) && a.state !== 'queued') throw new ConflictError(`Nothing to resolve: the attempt is ${a.state}`, 'nothing_to_resolve');
    await this.update(a.id, { resolved_at: new Date(), resolved_by: c.actor.type === 'user' ? c.actor.id : null, resolution });
    await this.audit.record({ action: 'delivery.resolved', entityType: 'invoice', entityId: a.invoice_id, after: { attemptId: a.id, state: a.state, resolution } });
  }

  /** Once an invoice reaches the customer, earlier failed tries for it leave the follow-up list. */
  private async resolveEarlier(done: Attempt): Promise<void> {
    await ctx()
      .trx.updateTable('delivery_attempt')
      .set({ resolved_at: new Date(), resolution: done.channel === 'post' ? 'Delivered later by post' : `Delivered later by email to ${(done.recipients as string[]).join(', ')}` })
      .where('invoice_id', '=', done.invoice_id)
      .where('id', '!=', done.id)
      .where('state', 'in', UNDELIVERED)
      .where('resolved_at', 'is', null)
      .execute();
  }

  async list(filter: { invoiceId?: string; state?: DeliveryState; channel?: 'email' | 'post'; followUp?: boolean }) {
    let q = ctx()
      .trx.selectFrom('delivery_attempt as a')
      .innerJoin('invoice', 'invoice.id', 'a.invoice_id')
      .innerJoin('customer', 'customer.id', 'invoice.customer_id')
      .selectAll('a')
      .select(['invoice.number', 'invoice.grand_total', 'invoice.currency', 'customer.id as customer_id', 'customer.legal_name', 'customer.delivery_route'])
      .orderBy('a.created_at', 'desc')
      .limit(500);
    if (filter.invoiceId) q = q.where('a.invoice_id', '=', filter.invoiceId);
    if (filter.state) q = q.where('a.state', '=', filter.state);
    if (filter.channel) q = q.where('a.channel', '=', filter.channel);
    if (filter.followUp) {
      q = q.where('a.resolved_at', 'is', null).where((eb) => eb.or([eb('a.state', 'in', UNDELIVERED), eb.and([eb('a.state', '=', 'queued'), eb('a.created_at', '<', sql<Date>`now() - ${STUCK_AFTER}::interval`)])]));
    }
    return (await q.execute()).map((r) => ({
      id: r.id,
      invoiceId: r.invoice_id,
      number: r.number,
      grandTotal: r.grand_total,
      currency: r.currency,
      customerId: r.customer_id,
      customerName: r.legal_name,
      deliveryRoute: r.delivery_route,
      channel: r.channel,
      state: r.state,
      recipients: r.recipients,
      fromAddress: r.from_address,
      replyTo: r.reply_to,
      subject: r.subject,
      body: r.body,
      templateVersion: r.template_version,
      attachmentSha256: r.attachment_sha256,
      messageId: r.message_id,
      providerResponse: r.provider_response,
      error: r.error,
      bounceStatus: r.bounce_status,
      bounceReason: r.bounce_reason,
      reason: r.reason,
      sentAt: r.sent_at,
      printedAt: r.printed_at,
      resolvedAt: r.resolved_at,
      resolution: r.resolution,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  // ---------------------------------------------------------------- helpers

  private async attempt(id: string): Promise<Attempt> {
    const a = await ctx().trx.selectFrom('delivery_attempt').selectAll().where('id', '=', id).executeTakeFirst();
    if (!a) throw new NotFoundError('Delivery attempt', id);
    return a;
  }

  private async update(id: string, values: Updateable<DeliveryAttemptTable>): Promise<void> {
    await ctx().trx.updateTable('delivery_attempt').set(values).where('id', '=', id).execute();
  }
}
