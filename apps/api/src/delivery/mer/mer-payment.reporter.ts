import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service.js';
import { ctx } from '../../infra/db/context.js';
import { OutboxWorker, PermanentFailure, type InTransaction, type OutboxJob } from '../outbox/outbox.worker.js';
import { MER_CLIENT } from './mer.service.js';
import { MerRejectedError, type MerCallRecord, type MerClient } from './mer.types.js';

/** MER states in which the document will never get an ElectronicId without a person acting. */
const NEVER_ACCEPTED = ['blocked', 'failed'];

/**
 * Reports payments of Croatian e-invoices to the Tax Administration through MER (markPaid,
 * API spec v2.6; spec §5.2 "report mark-paid/payment updates"). One report per allocation of a
 * payment, with the payment date and the allocated amount, method T (bank transfer).
 * A report waits until MER has accepted the invoice; payment status stays separate from delivery.
 */
@Injectable()
export class MerPaymentReporter implements OnModuleInit {
  private readonly log = new Logger(MerPaymentReporter.name);

  constructor(
    @Inject(MER_CLIENT) private readonly client: MerClient,
    private readonly worker: OutboxWorker,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.worker.register('mer.mark_paid', (job, tx) => this.report(job, tx));
  }

  async report(job: OutboxJob, tx: InTransaction): Promise<void> {
    const prep = await tx(async () => {
      const { trx } = ctx();
      const r = await trx
        .selectFrom('mer_payment_report as r')
        .innerJoin('payment_allocation as a', 'a.id', 'r.allocation_id')
        .innerJoin('payment as p', 'p.id', 'a.payment_id')
        .innerJoin('mer_document as m', 'm.invoice_id', 'r.invoice_id')
        .select(['r.id', 'r.state', 'r.invoice_id', 'a.amount', 'a.reversed_at', 'p.received_on', 'm.electronic_id', 'm.state as mer_state'])
        .where('r.allocation_id', '=', job.aggregateId)
        .executeTakeFirst();
      if (!r || r.state !== 'queued') return null;
      if (r.reversed_at) {
        await trx.updateTable('mer_payment_report').set({ state: 'not_needed', error: 'Allocation reversed before it was reported' }).where('id', '=', r.id).execute();
        return null;
      }
      if (!r.electronic_id) {
        if (NEVER_ACCEPTED.includes(r.mer_state)) {
          await trx.updateTable('mer_payment_report').set({ state: 'failed', error: `The invoice is ${r.mer_state} at MER; report the payment once it is sent` }).where('id', '=', r.id).execute();
          return null;
        }
        // Still on its way to MER: the outbox retries with growing delays.
        throw new Error(`Invoice ${r.invoice_id} has no ElectronicId yet; payment report waits`);
      }
      return r;
    });
    if (!prep) return;

    const calls: MerCallRecord[] = [];
    const payment = { electronicId: Number(prep.electronic_id), paymentDate: prep.received_on, paymentAmount: Number(prep.amount), paymentMethod: 'T' as const };
    try {
      const result = await this.client.markPaid(payment, (c) => calls.push(c));
      await tx(async () => {
        await this.logCalls(calls, prep.invoice_id);
        await ctx().trx.updateTable('mer_payment_report').set({ state: 'reported', electronic_id: prep.electronic_id, fiscalization_request_id: result.fiscalizationRequestId ?? null, reported_at: new Date(), error: null }).where('id', '=', prep.id).execute();
        await this.audit.record({ action: 'mer.payment_reported', entityType: 'invoice', entityId: prep.invoice_id, after: { ...payment, fiscalizationRequestId: result.fiscalizationRequestId } });
      });
      this.log.log({ msg: 'payment reported to MER', invoiceId: prep.invoice_id, electronicId: payment.electronicId, amount: payment.paymentAmount });
    } catch (e) {
      await tx(async () => {
        await this.logCalls(calls, prep.invoice_id);
        if (e instanceof MerRejectedError) await ctx().trx.updateTable('mer_payment_report').set({ state: 'failed', error: e.message.slice(0, 2000) }).where('id', '=', prep.id).execute();
      });
      if (e instanceof MerRejectedError) throw new PermanentFailure(e.message);
      throw e;
    }
  }

  private async logCalls(calls: MerCallRecord[], invoiceId: string): Promise<void> {
    const c = ctx();
    for (const r of calls.splice(0)) {
      await c.trx
        .insertInto('provider_call')
        .values({ tenant_id: c.tenantId, provider: `mer-${this.client.mode}`, operation: r.operation, invoice_id: invoiceId, http_status: r.httpStatus, ok: r.ok, duration_ms: r.durationMs, request: JSON.stringify(r.request), response: r.response === undefined ? null : JSON.stringify(r.response), error: r.error, correlation_id: c.correlationId })
        .execute();
    }
  }
}
