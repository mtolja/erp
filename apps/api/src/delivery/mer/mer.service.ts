import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import { ConflictError, NotFoundError } from '../../common/errors.js';
import { DocumentsService } from '../../documents/documents.service.js';
import { ctx } from '../../infra/db/context.js';
import type { MerDocumentTable, MerState } from '../../infra/db/schema.js';
import type { Updateable } from 'kysely';
import { OutboxService } from '../outbox/outbox.service.js';
import { OutboxWorker, PermanentFailure, type InTransaction, type OutboxJob } from '../outbox/outbox.worker.js';
import { fiscalizationOf, isFinal, MAX_STATUS_CHECKS, nextCheckDelayMs, stateForMerStatus } from './mer-status.js';
import { MerRejectedError, type MerCallRecord, type MerClient, type MerOutboxEntry, type MerSendResult } from './mer.types.js';

export const MER_CLIENT = Symbol('MER_CLIENT');

/** How far back the hourly reconciliation compares MER's outbox with ours. */
const RECONCILE_DAYS = 3;
const HOUR = 3_600_000;

/**
 * Sends issued invoices to MER and follows them until MER has a final word (spec §5.2,
 * architecture "MER outbound"). Rules that keep us from sending a number twice (MER and the Tax
 * Administration accept one send per number per calendar year):
 *  - the state "sending" is committed before the call, so a crash leaves a trace;
 *  - before sending again after such a crash, MER's outbox is searched for the number first;
 *  - a document MER accepted (it has an ElectronicId) is never sent again from here; a correction
 *    is a new document (storno / cancel-and-reissue).
 */
@Injectable()
export class MerService implements OnModuleInit {
  private readonly log = new Logger(MerService.name);

  constructor(
    @Inject(MER_CLIENT) private readonly client: MerClient,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly worker: OutboxWorker,
  ) {}

  onModuleInit(): void {
    this.worker.register('mer.send', (job, tx) => this.send(job.aggregateId, tx));
    this.worker.register('mer.status', (job, tx) => this.checkStatus(job.aggregateId, tx));
    this.worker.register('mer.reconcile', (job, tx) => this.scheduledReconcile(job, tx));
    this.log.log({ msg: 'MER adapter ready', mode: this.client.mode });
  }

  get mode(): string {
    return this.client.mode;
  }

  // ---------------------------------------------------------------- sending

  async send(invoiceId: string, tx: InTransaction): Promise<void> {
    const prep = await tx(async () => {
      const doc = await this.row(invoiceId);
      if (doc.electronic_id || doc.state === 'blocked') return null; // already accepted, or waiting for a person
      if (doc.state === 'failed') return null; // refused earlier; a person decides (resend or correction)
      const problems = await this.documents.eInvoiceProblems(invoiceId);
      if (problems.length) {
        await this.update(invoiceId, { state: 'blocked', problems: JSON.stringify(problems), last_error: problems.map((p) => p.message).join('; ') });
        await this.audit.record({ action: 'mer.blocked', entityType: 'invoice', entityId: invoiceId, after: { problems } });
        return null;
      }
      const ubl = await this.documents.invoiceUbl(invoiceId);
      const crashedAttempt = doc.state === 'sending' ? doc.sending_started_at : null;
      await this.update(invoiceId, { state: 'sending', sending_started_at: crashedAttempt ?? new Date(), ubl_sha256: ubl.sha256, last_error: null });
      const number = (await ctx().trx.selectFrom('invoice').select('number').where('id', '=', invoiceId).executeTakeFirstOrThrow()).number!;
      return { xml: ubl.xml.toString('utf8'), number, crashedAttempt };
    });
    if (!prep) return;

    const calls: MerCallRecord[] = [];
    if (prep.crashedAttempt) {
      // A previous attempt may have reached MER before we could record it: look before sending again.
      const from = new Date(prep.crashedAttempt.getTime() - 15 * 60_000);
      const found = await this.callMer(calls, invoiceId, tx, () => this.client.queryOutbox({ From: from.toISOString(), To: new Date().toISOString() }, (r) => calls.push(r)));
      const match = found.find((e) => e.DocumentNr === prep.number);
      if (match) {
        await tx(async () => {
          await this.logCalls(calls, invoiceId);
          await this.recordAccepted(invoiceId, match, 'mer.send_adopted');
        });
        return;
      }
    }

    let result: MerSendResult;
    try {
      result = await this.callMer(calls, invoiceId, tx, () => this.client.send(prep.xml, (r) => calls.push(r)), { refusalHandledByCaller: true });
    } catch (e) {
      if (!(e instanceof MerRejectedError)) throw e; // outage: the worker retries; state stays "sending"
      await tx(async () => {
        await this.update(invoiceId, { state: 'failed', last_error: e.message, sending_started_at: null });
        await this.audit.record({ action: 'mer.send_refused', entityType: 'invoice', entityId: invoiceId, after: { error: e.message, httpStatus: e.httpStatus } });
      });
      this.log.warn({ msg: 'MER refused invoice', invoiceId, number: prep.number, error: e.message });
      return;
    }
    await tx(async () => {
      await this.logCalls(calls, invoiceId);
      await this.recordAccepted(invoiceId, result, 'mer.sent');
    });
    this.log.log({ msg: 'invoice sent to MER', invoiceId, number: prep.number, electronicId: result.ElectronicId, status: result.StatusName });
  }

  /** MER has the document: keep its ElectronicId and status, and start following it. */
  private async recordAccepted(invoiceId: string, r: MerSendResult, action: string): Promise<void> {
    await this.update(invoiceId, {
      state: stateForMerStatus(r.StatusId),
      electronic_id: String(r.ElectronicId),
      mer_status_id: r.StatusId,
      mer_status_name: r.StatusName,
      sent_at: r.Sent ? new Date(r.Sent) : new Date(),
      delivered_at: r.Delivered ? new Date(r.Delivered) : null,
      last_error: null,
    });
    await this.outbox.enqueue('mer.status', { type: 'invoice', id: invoiceId }, {}, nextCheckDelayMs(0));
    await this.audit.record({ action, entityType: 'invoice', entityId: invoiceId, after: { electronicId: r.ElectronicId, status: r.StatusName } });
  }

  // ---------------------------------------------------------------- status

  async checkStatus(invoiceId: string, tx: InTransaction): Promise<void> {
    const doc = await tx(() => this.row(invoiceId));
    if (!doc.electronic_id || isFinal(doc.state, doc.fiscalization_status)) return;
    const id = Number(doc.electronic_id);
    const calls: MerCallRecord[] = [];
    const [entry] = await this.callMer(calls, invoiceId, tx, () => this.client.queryOutbox({ ElectronicId: id }, (r) => calls.push(r)));
    const fisc = fiscalizationOf(await this.callMer(calls, invoiceId, tx, () => this.client.fiscalizationStatusOutbox(id, (r) => calls.push(r))));

    await tx(async () => {
      await this.logCalls(calls, invoiceId);
      let state: MerState = entry ? stateForMerStatus(entry.StatusId) : doc.state;
      // Failed fiscalization is a legal problem even if the buyer received the invoice.
      if (fisc?.status === 'unsuccessful') state = 'failed';
      const checks = doc.status_checks + 1;
      await this.update(invoiceId, {
        state,
        mer_status_id: entry?.StatusId ?? doc.mer_status_id,
        mer_status_name: entry?.StatusName ?? doc.mer_status_name,
        delivered_at: entry?.Delivered ? new Date(entry.Delivered) : doc.delivered_at,
        fiscalization_status: fisc?.status ?? doc.fiscalization_status,
        fiscalization_error: fisc?.error ?? doc.fiscalization_error,
        last_checked_at: new Date(),
        status_checks: checks,
        last_error: state === 'failed' ? (fisc?.error ?? `MER status ${entry?.StatusName ?? doc.mer_status_name}`) : null,
      });
      if (state !== doc.state || (fisc?.status ?? null) !== doc.fiscalization_status) {
        await this.audit.record({ action: 'mer.status_changed', entityType: 'invoice', entityId: invoiceId, before: { state: doc.state, fiscalization: doc.fiscalization_status }, after: { state, status: entry?.StatusName, fiscalization: fisc?.status ?? null, error: fisc?.error ?? null } });
      }
      if (state === 'failed') this.log.error({ msg: 'MER document failed', invoiceId, electronicId: id, status: entry?.StatusName, fiscalization: fisc });
      if (!isFinal(state, fisc?.status ?? doc.fiscalization_status) && checks < MAX_STATUS_CHECKS) {
        await this.outbox.enqueue('mer.status', { type: 'invoice', id: invoiceId }, {}, nextCheckDelayMs(checks));
      }
    });
  }

  // ---------------------------------------------------------------- reconciliation

  /**
   * Compares MER's outbox for the last days with ours. Adopts ElectronicIds of sends we never
   * recorded, and lists documents MER has that we don't (sent outside the ERP) and documents we
   * think MER has but it doesn't show.
   */
  async reconcile(tx: InTransaction, now = new Date()) {
    const from = new Date(now.getTime() - RECONCILE_DAYS * 24 * HOUR);
    const calls: MerCallRecord[] = [];
    const entries = await this.callMer(calls, null, tx, () => this.client.queryOutbox({ From: from.toISOString(), To: now.toISOString() }, (r) => calls.push(r)));
    return tx(async () => {
      const { trx, tenantId } = ctx();
      await this.logCalls(calls, null);
      const ours = await trx
        .selectFrom('mer_document')
        .innerJoin('invoice', 'invoice.id', 'mer_document.invoice_id')
        .select(['mer_document.invoice_id', 'mer_document.state', 'mer_document.electronic_id', 'mer_document.sent_at', 'invoice.number', 'invoice.number_year'])
        .where((eb) => eb.or([eb('mer_document.sent_at', '>=', from), eb('mer_document.state', 'in', ['queued', 'sending'])]))
        .execute();
      let matched = 0;
      let adopted = 0;
      const unknown: { electronicId: number; documentNr: string }[] = [];
      for (const e of entries) {
        const mine = ours.find((o) => (o.electronic_id && Number(o.electronic_id) === e.ElectronicId) || (!o.electronic_id && o.number === e.DocumentNr && String(o.number_year) === yearOf(e)));
        if (!mine) {
          unknown.push({ electronicId: e.ElectronicId, documentNr: e.DocumentNr });
          continue;
        }
        matched++;
        if (!mine.electronic_id) {
          await this.recordAccepted(mine.invoice_id, e, 'mer.send_adopted');
          adopted++;
        }
      }
      const seen = new Set(entries.map((e) => e.ElectronicId));
      const missing = ours.filter((o) => o.electronic_id && o.sent_at && o.sent_at >= from && !seen.has(Number(o.electronic_id))).map((o) => ({ invoiceId: o.invoice_id, number: o.number, electronicId: o.electronic_id }));
      const row = await trx
        .insertInto('mer_reconciliation')
        .values({ tenant_id: tenantId, window_from: from, window_to: now, mer_documents: entries.length, matched, adopted, unknown: JSON.stringify(unknown), missing: JSON.stringify(missing) })
        .returning(['id', 'created_at'])
        .executeTakeFirstOrThrow();
      await this.audit.record({ action: 'mer.reconciled', entityType: 'mer_reconciliation', entityId: row.id, after: { merDocuments: entries.length, matched, adopted, unknown: unknown.length, missing: missing.length } });
      if (unknown.length || missing.length) this.log.warn({ msg: 'MER reconciliation found differences', unknown, missing });
      return { id: row.id, createdAt: row.created_at, windowFrom: from, windowTo: now, merDocuments: entries.length, matched, adopted, unknown, missing };
    });
  }

  /**
   * Runs hourly through the outbox itself, so it survives restarts and runs once per tenant.
   * A run a person asked for (payload.manual) does not schedule another one.
   */
  private async scheduledReconcile(job: OutboxJob, tx: InTransaction): Promise<void> {
    await this.reconcile(tx);
    if (!job.payload.manual) await tx(() => this.outbox.enqueue('mer.reconcile', { type: 'tenant', id: job.aggregateId }, {}, HOUR));
  }

  /** A person asks for a comparison now; the worker runs it within seconds (it talks to MER, the API does not). */
  async requestReconcile(): Promise<{ queued: true }> {
    const { tenantId } = ctx();
    await this.outbox.enqueue('mer.reconcile', { type: 'tenant', id: tenantId }, { manual: true });
    await this.audit.record({ action: 'mer.reconcile_requested', entityType: 'mer_reconciliation', entityId: null });
    return { queued: true };
  }

  /** Called when the worker starts: make sure exactly one reconciliation is scheduled. */
  async ensureReconcileScheduled(tx: InTransaction): Promise<void> {
    await tx(async () => {
      const { tenantId } = ctx();
      if (!(await this.outbox.hasPending('mer.reconcile', tenantId))) await this.outbox.enqueue('mer.reconcile', { type: 'tenant', id: tenantId }, {}, 60_000);
    });
  }

  // ---------------------------------------------------------------- people

  async list(filter: { state?: MerState }) {
    let q = ctx()
      .trx.selectFrom('mer_document')
      .innerJoin('invoice', 'invoice.id', 'mer_document.invoice_id')
      .innerJoin('customer', 'customer.id', 'invoice.customer_id')
      .selectAll('mer_document')
      .select(['invoice.number', 'invoice.invoice_date', 'invoice.grand_total', 'invoice.currency', 'customer.legal_name'])
      .orderBy('mer_document.created_at', 'desc')
      .limit(500);
    if (filter.state) q = q.where('mer_document.state', '=', filter.state);
    return (await q.execute()).map((r) => ({ ...view(r), number: r.number, invoiceDate: r.invoice_date, grandTotal: r.grand_total, currency: r.currency, customerName: r.legal_name }));
  }

  async forInvoice(invoiceId: string) {
    const { trx } = ctx();
    const doc = await trx.selectFrom('mer_document').selectAll().where('invoice_id', '=', invoiceId).executeTakeFirst();
    const calls = await trx.selectFrom('provider_call').select(['id', 'operation', 'http_status', 'ok', 'duration_ms', 'error', 'created_at']).where('invoice_id', '=', invoiceId).orderBy('id').execute();
    return { mer: doc ? view(doc) : null, calls: calls.map((c) => ({ id: c.id, operation: c.operation, httpStatus: c.http_status, ok: c.ok, durationMs: c.duration_ms, error: c.error, createdAt: c.created_at })) };
  }

  async reconciliations() {
    return ctx().trx.selectFrom('mer_reconciliation').selectAll().orderBy('created_at', 'desc').limit(50).execute();
  }

  /**
   * Send again after MER refused the send (wrong credentials, recipient not yet registered...).
   * Only while MER never accepted the document: an accepted number is never sent twice.
   */
  async resend(invoiceId: string, reason: string): Promise<void> {
    const doc = await this.row(invoiceId);
    if (doc.electronic_id) throw new ConflictError('MER already accepted this invoice; correct it with a storno or credit note instead of sending it again', 'mer_already_accepted');
    if (doc.state !== 'failed') throw new ConflictError(`Only a refused send can be repeated (now: ${doc.state})`, 'mer_not_failed');
    await this.update(invoiceId, { state: 'queued', last_error: null, sending_started_at: null });
    await this.outbox.enqueue('mer.send', { type: 'invoice', id: invoiceId }, { resend: true });
    await this.audit.record({ action: 'mer.resend_requested', entityType: 'invoice', entityId: invoiceId, before: { state: doc.state, error: doc.last_error }, after: { state: 'queued' }, metadata: { reason } });
  }

  // ---------------------------------------------------------------- helpers

  private async row(invoiceId: string) {
    const doc = await ctx().trx.selectFrom('mer_document').selectAll().where('invoice_id', '=', invoiceId).executeTakeFirst();
    if (!doc) throw new NotFoundError('MER document for invoice', invoiceId);
    return doc;
  }

  private async update(invoiceId: string, values: Updateable<MerDocumentTable>): Promise<void> {
    await ctx().trx.updateTable('mer_document').set(values).where('invoice_id', '=', invoiceId).execute();
  }

  /**
   * Runs one MER call and saves the call log if it fails (on success the caller saves it with the
   * result, in the same transaction). A refused query or status call will not succeed on retry, so
   * it parks the job for a person; a refused send is handled by the caller.
   */
  private async callMer<T>(calls: MerCallRecord[], invoiceId: string | null, tx: InTransaction, fn: () => Promise<T>, opts: { refusalHandledByCaller?: boolean } = {}): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      await tx(() => this.logCalls(calls, invoiceId));
      if (e instanceof MerRejectedError && !opts.refusalHandledByCaller) throw new PermanentFailure(e.message);
      throw e;
    }
  }

  private async logCalls(calls: MerCallRecord[], invoiceId: string | null): Promise<void> {
    const c = ctx();
    for (const r of calls.splice(0)) {
      await c.trx
        .insertInto('provider_call')
        .values({ tenant_id: c.tenantId, provider: `mer-${this.client.mode}`, operation: r.operation, invoice_id: invoiceId, http_status: r.httpStatus, ok: r.ok, duration_ms: r.durationMs, request: JSON.stringify(r.request), response: r.response === undefined ? null : JSON.stringify(r.response), error: r.error, correlation_id: c.correlationId })
        .execute();
    }
  }
}

function yearOf(e: MerOutboxEntry): string {
  return (e.Issued ?? e.Created ?? '').slice(0, 4);
}

function view(r: { invoice_id: string; state: MerState; electronic_id: string | null; mer_status_id: number | null; mer_status_name: string | null; fiscalization_status: string | null; fiscalization_error: string | null; sent_at: Date | null; delivered_at: Date | null; last_checked_at: Date | null; status_checks: number; problems: unknown; last_error: string | null; updated_at: Date }) {
  return {
    invoiceId: r.invoice_id,
    state: r.state,
    electronicId: r.electronic_id,
    merStatus: r.mer_status_name,
    fiscalization: r.fiscalization_status,
    fiscalizationError: r.fiscalization_error,
    sentAt: r.sent_at,
    deliveredAt: r.delivered_at,
    lastCheckedAt: r.last_checked_at,
    statusChecks: r.status_checks,
    problems: r.problems,
    lastError: r.last_error,
    updatedAt: r.updated_at,
  };
}
