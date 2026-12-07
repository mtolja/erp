import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { MER_CLIENT } from '../delivery/mer/mer.service.js';
import { MerRejectedError, type MerCallRecord, type MerClient, type MerInboxEntry } from '../delivery/mer/mer.types.js';
import { OutboxService } from '../delivery/outbox/outbox.service.js';
import { OutboxWorker, PermanentFailure, type InTransaction, type OutboxJob } from '../delivery/outbox/outbox.worker.js';
import { ConflictError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import { SupplierInvoicesService } from './supplier-invoices.service.js';
import { SuppliersService } from './suppliers.service.js';
import { readUbl, UblReadError, type ReceivedUbl } from './ubl-reader.js';

/** How often the inbox is read. MER has no push for received documents, so we poll. */
export const MER_INBOX_POLL_MS = 15 * 60_000;
/**
 * Each poll reads again from two days before where the last one stopped. Documents already
 * imported are skipped by ElectronicId, so the overlap costs little and covers late status updates,
 * clock differences and a poll that died half way.
 */
const OVERLAP_MS = 2 * 24 * 3600_000;
/** On the very first poll, look back this far (MER keeps the inbox longer; older documents can be fetched by hand). */
const FIRST_LOOKBACK_MS = 30 * 24 * 3600_000;

export interface InboxPollSummary {
  listed: number;
  imported: number;
  alreadyKnown: number;
  failed: number;
}

/**
 * Brings received e-invoices from MER into Ulazni računi (spec §4.5.2, phase 1C) and reports
 * rejections back through MER (gap review C3: the Tax Administration must learn of a rejected
 * e-invoice by the 20th of the following month).
 *
 * Each document is imported in its own transaction, so one bad document never blocks the rest.
 * The cursor moves only when every listed document was imported or was already known.
 */
@Injectable()
export class MerInboxService implements OnModuleInit {
  private readonly log = new Logger(MerInboxService.name);

  constructor(
    @Inject(MER_CLIENT) private readonly client: MerClient,
    private readonly worker: OutboxWorker,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly invoices: SupplierInvoicesService,
    private readonly suppliers: SuppliersService,
  ) {}

  onModuleInit(): void {
    this.worker.register('mer.inbox', async (job, tx) => {
      await this.poll(job, tx);
    });
    this.worker.register('mer.reject', (job, tx) => this.reportRejection(job, tx));
  }

  /** Called when the worker starts: keep exactly one inbox poll scheduled. */
  async ensureInboxPollScheduled(tx: InTransaction): Promise<void> {
    await tx(async () => {
      const { tenantId } = ctx();
      if (!(await this.outbox.hasPending('mer.inbox', tenantId))) await this.outbox.enqueue('mer.inbox', { type: 'tenant', id: tenantId }, {}, 30_000);
    });
  }

  /** "Read MER inbox now" from the screen: a one-off poll that does not reschedule itself. */
  async requestPoll(): Promise<void> {
    const { tenantId } = ctx();
    await this.outbox.enqueue('mer.inbox', { type: 'tenant', id: tenantId }, { manual: true });
  }

  // ------------------------------------------------------------------ inbox

  async poll(job: OutboxJob, tx: InTransaction): Promise<InboxPollSummary> {
    const startedAt = new Date();
    const cursor = await tx(() => ctx().trx.selectFrom('mer_inbox_cursor').select('polled_until').executeTakeFirst());
    const from = cursor ? new Date(cursor.polled_until.getTime() - OVERLAP_MS) : new Date(startedAt.getTime() - FIRST_LOOKBACK_MS);
    const calls: MerCallRecord[] = [];
    const summary: InboxPollSummary = { listed: 0, imported: 0, alreadyKnown: 0, failed: 0 };
    try {
      const entries = await this.client.queryInbox({ From: from.toISOString(), To: startedAt.toISOString() }, (c) => calls.push(c));
      summary.listed = entries.length;
      await tx(() => this.logCalls(calls, null));
      for (const entry of entries) summary[await this.importOne(entry, tx)]++;
      if (summary.failed === 0) {
        await tx(async () => {
          const { trx, tenantId } = ctx();
          await trx
            .insertInto('mer_inbox_cursor')
            .values({ tenant_id: tenantId, polled_until: startedAt })
            .onConflict((oc) => oc.column('tenant_id').doUpdateSet({ polled_until: startedAt, updated_at: new Date() }))
            .execute();
        });
      }
      if (summary.listed) this.log.log({ msg: 'MER inbox read', from: from.toISOString(), ...summary });
    } finally {
      if (calls.length) await tx(() => this.logCalls(calls, null));
      if (!job.payload.manual) await tx(() => this.outbox.enqueue('mer.inbox', { type: 'tenant', id: job.aggregateId }, {}, MER_INBOX_POLL_MS));
    }
    return summary;
  }

  private async importOne(entry: MerInboxEntry, tx: InTransaction): Promise<'imported' | 'alreadyKnown' | 'failed'> {
    const known = await tx(() => ctx().trx.selectFrom('supplier_invoice').select('id').where('mer_electronic_id', '=', String(entry.ElectronicId)).executeTakeFirst());
    if (known) return 'alreadyKnown';
    const calls: MerCallRecord[] = [];
    let xml: string;
    try {
      xml = await this.client.receive(entry.ElectronicId, (c) => calls.push(c));
    } catch (e) {
      await tx(() => this.logCalls(calls, null));
      this.log.warn({ msg: 'MER document could not be downloaded; next poll tries again', electronicId: entry.ElectronicId, error: (e as Error).message });
      return 'failed';
    }
    try {
      const id = await tx(async () => {
        let ubl: ReceivedUbl | null = null;
        let readError: string | null = null;
        try {
          ubl = readUbl(xml);
        } catch (e) {
          if (!(e instanceof UblReadError)) throw e;
          readError = e.message;
        }
        const oib = ubl?.supplier.oib ?? (entry.SenderBusinessNumber && /^\d{11}$/.test(entry.SenderBusinessNumber) ? entry.SenderBusinessNumber : null);
        const supplier = await this.suppliers.findByTaxId(oib, ubl?.supplier.vatId ?? null);
        const { trx, tenantId } = ctx();
        const row = await trx
          .insertInto('supplier_invoice')
          .values({
            tenant_id: tenantId,
            source: 'mer',
            state: 'received',
            mer_electronic_id: String(entry.ElectronicId),
            mer_status_id: entry.StatusId,
            mer_status_name: entry.StatusName,
            sender_name: ubl?.supplier.name ?? entry.SenderBusinessName ?? null,
            sender_tax_id: ubl?.supplier.vatId ?? oib,
            supplier_id: supplier?.id ?? null,
            cost_center: supplier?.default_cost_center ?? null,
            document_type: ubl?.documentType ?? 'invoice',
            number: ubl?.number ?? entry.DocumentNr ?? null,
            issue_date: ubl?.issueDate ?? null,
            due_date: ubl?.dueDate ?? null,
            delivery_period: ubl?.deliveryPeriod ?? null,
            currency: ubl?.currency ?? null,
            net_total: ubl?.netTotal ?? null,
            vat_total: ubl?.vatTotal ?? null,
            total: ubl?.total ?? null,
            tax_breakdown: JSON.stringify(ubl?.breakdown ?? []),
            lines: JSON.stringify(ubl?.lines ?? []),
            iban: ubl?.iban ?? null,
            payment_reference: ubl?.paymentReference ?? null,
            po_reference: ubl?.poReference ?? null,
            description: readError ? `The e-invoice could not be read: ${readError}` : null,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.invoices.storeDocument(row.id, { fileName: `mer-${entry.ElectronicId}.xml`, mediaType: 'application/xml', bytes: Buffer.from(xml, 'utf8') });
        await this.logCalls(calls, row.id);
        await this.invoices.recheck(row.id);
        await this.audit.record({ action: 'supplier_invoice.received_from_mer', entityType: 'supplier_invoice', entityId: row.id, after: { electronicId: entry.ElectronicId, number: entry.DocumentNr, sender: entry.SenderBusinessName, supplierMatched: Boolean(supplier), readError } });
        return row.id;
      });
      this.log.log({ msg: 'supplier e-invoice imported', electronicId: entry.ElectronicId, supplierInvoiceId: id });
      return 'imported';
    } catch (e) {
      // A unique violation means another poll imported it in the meantime.
      if ((e as { code?: string }).code === '23505') return 'alreadyKnown';
      this.log.error({ msg: 'MER document could not be imported; next poll tries again', electronicId: entry.ElectronicId, error: (e as Error).message });
      return 'failed';
    }
  }

  // ------------------------------------------------------------------ rejection

  async reportRejection(job: OutboxJob, tx: InTransaction): Promise<void> {
    const inv = await tx(() =>
      ctx()
        .trx.selectFrom('supplier_invoice')
        .select(['id', 'mer_electronic_id', 'rejection_report', 'rejection_reason', 'rejection_reason_type', 'rejected_at'])
        .where('id', '=', job.aggregateId)
        .executeTakeFirst(),
    );
    if (!inv || inv.rejection_report !== 'queued') return;
    const rejection = {
      electronicId: Number(inv.mer_electronic_id),
      rejectionDate: zagrebDate(inv.rejected_at!),
      rejectionReasonType: inv.rejection_reason_type as 'N' | 'U' | 'O',
      rejectionReasonDescription: inv.rejection_reason!.slice(0, 1000),
    };
    const calls: MerCallRecord[] = [];
    try {
      const result = await this.client.reject(rejection, (c) => calls.push(c));
      await tx(async () => {
        await this.logCalls(calls, inv.id);
        await ctx().trx.updateTable('supplier_invoice').set({ rejection_report: 'reported', rejection_reported_at: new Date(), rejection_report_error: null }).where('id', '=', inv.id).execute();
        await this.audit.record({ action: 'mer.rejection_reported', entityType: 'supplier_invoice', entityId: inv.id, after: { ...rejection, fiscalizationRequestId: result.fiscalizationRequestId } });
      });
      this.log.log({ msg: 'rejection reported to MER', supplierInvoiceId: inv.id, electronicId: rejection.electronicId });
    } catch (e) {
      await tx(async () => {
        await this.logCalls(calls, inv.id);
        const set = e instanceof MerRejectedError ? { rejection_report: 'failed' as const, rejection_report_error: e.message.slice(0, 2000) } : { rejection_report_error: (e as Error).message.slice(0, 2000) };
        await ctx().trx.updateTable('supplier_invoice').set(set).where('id', '=', inv.id).execute();
      });
      if (e instanceof MerRejectedError) throw new PermanentFailure(e.message);
      throw e; // MER unavailable: the outbox retries with growing delays
    }
  }

  /** A failed report can be sent again once the cause is fixed (e.g. reason text too long, MER outage). */
  async retryRejectionReport(id: string): Promise<void> {
    const inv = await this.invoices.row(id, true);
    if (inv.rejection_report !== 'failed') throw new ConflictError('Only a failed rejection report can be retried', 'not_failed');
    await ctx().trx.updateTable('supplier_invoice').set({ rejection_report: 'queued', rejection_report_error: null }).where('id', '=', id).execute();
    await this.outbox.enqueue('mer.reject', { type: 'supplier_invoice', id }, {});
    await this.audit.record({ action: 'mer.rejection_report_retried', entityType: 'supplier_invoice', entityId: id });
  }

  private async logCalls(calls: MerCallRecord[], supplierInvoiceId: string | null): Promise<void> {
    const c = ctx();
    for (const r of calls.splice(0)) {
      await c.trx
        .insertInto('provider_call')
        .values({ tenant_id: c.tenantId, provider: `mer-${this.client.mode}`, operation: r.operation, supplier_invoice_id: supplierInvoiceId, http_status: r.httpStatus, ok: r.ok, duration_ms: r.durationMs, request: JSON.stringify(r.request), response: r.response === undefined ? null : JSON.stringify(r.response), error: r.error, correlation_id: c.correlationId })
        .execute();
    }
  }
}

/** The calendar day in Zagreb: the rejection date the Tax Administration sees. */
function zagrebDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
