import { Injectable, Logger } from '@nestjs/common';
import { dec, normalizeReference } from '@erp/domain';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { OutboxService } from '../delivery/outbox/outbox.service.js';
import { ctx } from '../infra/db/context.js';
import { ReceivablesService, zagrebToday } from './receivables.service.js';

export interface NewPayment {
  customerId: string | null;
  receivedOn: string;
  amount: string;
  currency: string;
  sellerBankAccountId: string;
  payerName: string | null;
  payerIban: string | null;
  reference: string | null;
  note: string | null;
}

/**
 * Money received and what it pays (spec §5 payment reconciliation, Phase 1 = manual entry).
 * A payment can pay several invoices, an invoice can be paid by several payments, and what is not
 * allocated stays as unapplied cash on the payment. Allocations are reversed, never deleted.
 * Each allocation to an invoice MER accepted is reported to the Tax Administration through MER
 * (markPaid) by the worker.
 */
@Injectable()
export class PaymentsService {
  private readonly log = new Logger(PaymentsService.name);

  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly receivables: ReceivablesService,
  ) {}

  async create(input: NewPayment): Promise<{ id: string }> {
    const c = ctx();
    if (input.receivedOn > zagrebToday()) throw new ValidationError('A payment cannot be received in the future', undefined, 'future_date');
    const bank = await c.trx.selectFrom('seller_bank_account').select(['id', 'iban']).where('id', '=', input.sellerBankAccountId).executeTakeFirst();
    if (!bank) throw new ValidationError('Unknown receiving bank account', undefined, 'unknown_bank_account');
    if (input.customerId) {
      const customer = await c.trx.selectFrom('customer').select('id').where('id', '=', input.customerId).executeTakeFirst();
      if (!customer) throw new NotFoundError('Customer', input.customerId);
    }
    const row = await c.trx
      .insertInto('payment')
      .values({ tenant_id: c.tenantId, customer_id: input.customerId, received_on: input.receivedOn, amount: input.amount, currency: input.currency, seller_bank_account_id: input.sellerBankAccountId, payer_name: input.payerName, payer_iban: input.payerIban, reference: input.reference, note: input.note, created_by: userId() })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'payment.recorded', entityType: 'payment', entityId: row.id, after: input });
    return row;
  }

  /** Who paid, for cash entered as unidentified. Set once. */
  async assignCustomer(paymentId: string, customerId: string): Promise<void> {
    const p = await this.payment(paymentId);
    if (p.customer_id) throw new ConflictError('The payment already has a customer', 'customer_set');
    await ctx().trx.updateTable('payment').set({ customer_id: customerId }).where('id', '=', paymentId).execute();
    await this.audit.record({ action: 'payment.customer_assigned', entityType: 'payment', entityId: paymentId, after: { customerId } });
  }

  /** A wrong entry: reverse its allocations first, then void it with a reason. */
  async void(paymentId: string, reason: string): Promise<void> {
    const p = await this.payment(paymentId, true);
    if (p.voided_at) throw new ConflictError('Already voided', 'already_voided');
    const active = await ctx().trx.selectFrom('payment_allocation').select('id').where('payment_id', '=', paymentId).where('reversed_at', 'is', null).executeTakeFirst();
    if (active) throw new ConflictError('Reverse the allocations of this payment first', 'has_allocations');
    await ctx().trx.updateTable('payment').set({ voided_at: new Date(), voided_by: userId(), void_reason: reason }).where('id', '=', paymentId).execute();
    await this.audit.record({ action: 'payment.voided', entityType: 'payment', entityId: paymentId, metadata: { reason } });
  }

  /**
   * Pay (part of) an invoice from a payment. Both rows are locked, so two people allocating at once
   * cannot overpay an invoice or spend the same cash twice.
   */
  async allocate(paymentId: string, invoiceId: string, amount: string): Promise<{ id: string }> {
    const c = ctx();
    const p = await this.payment(paymentId, true);
    if (p.voided_at) throw new ConflictError('The payment is voided', 'payment_voided');
    const inv = await c.trx.selectFrom('invoice').select(['id', 'customer_id', 'currency', 'status', 'document_type', 'number']).where('id', '=', invoiceId).forUpdate().executeTakeFirst();
    if (!inv || inv.status !== 'issued') throw new NotFoundError('Issued invoice', invoiceId);
    if (inv.document_type !== 'invoice') throw new ConflictError('Payments go to the invoice; its storno and credit notes reduce its balance', 'not_an_invoice');
    if (inv.currency !== p.currency) throw new ConflictError(`The payment is in ${p.currency}, the invoice in ${inv.currency}; cross-currency allocation is not supported in Phase 1`, 'currency_mismatch');
    if (p.customer_id && p.customer_id !== inv.customer_id) throw new ConflictError('The invoice belongs to another customer than the payment', 'customer_mismatch');

    const value = dec(amount);
    const balance = await this.receivables.balance(invoiceId);
    if (value.greaterThan(dec(balance.open))) throw new ValidationError(`Invoice ${inv.number} has only ${balance.open} ${inv.currency} open`, undefined, 'over_allocation');
    const unapplied = await this.unapplied(paymentId, p.amount);
    if (value.greaterThan(unapplied)) throw new ValidationError(`The payment has only ${unapplied.toFixed(2)} ${p.currency} left to allocate`, undefined, 'payment_exhausted');

    if (!p.customer_id) await c.trx.updateTable('payment').set({ customer_id: inv.customer_id }).where('id', '=', paymentId).execute();
    const row = await c.trx
      .insertInto('payment_allocation')
      .values({ tenant_id: c.tenantId, kind: 'payment', payment_id: paymentId, invoice_id: invoiceId, amount: value.toFixed(2), created_by: userId() })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.afterSettlement(invoiceId);
    await this.queueMerReport(row.id, invoiceId);
    await this.audit.record({ action: 'payment.allocated', entityType: 'invoice', entityId: invoiceId, after: { allocationId: row.id, paymentId, amount: value.toFixed(2), openBefore: balance.open } });
    return row;
  }

  /** Undo an allocation (wrong invoice). A payment already reported to MER stays reported: flagged for a person. */
  async reverse(allocationId: string, reason: string): Promise<{ reportedToMer: boolean }> {
    const c = ctx();
    const a = await c.trx.selectFrom('payment_allocation').selectAll().where('id', '=', allocationId).forUpdate().executeTakeFirst();
    if (!a) throw new NotFoundError('Allocation', allocationId);
    if (a.reversed_at) throw new ConflictError('Already reversed', 'already_reversed');
    await c.trx.updateTable('payment_allocation').set({ reversed_at: new Date(), reversed_by: userId(), reversal_reason: reason }).where('id', '=', allocationId).execute();
    const report = await c.trx.selectFrom('mer_payment_report').select(['id', 'state']).where('allocation_id', '=', allocationId).executeTakeFirst();
    const reportedToMer = report?.state === 'reported';
    if (report?.state === 'queued') await c.trx.updateTable('mer_payment_report').set({ state: 'not_needed', error: 'Allocation reversed before it was reported' }).where('id', '=', report.id).execute();
    if (reportedToMer) {
      // The Tax Administration has no "unpay"; the person correcting this must decide what to report next.
      await c.trx.updateTable('mer_payment_report').set({ error: `Allocation reversed after it was reported: ${reason}` }).where('id', '=', report.id).execute();
      this.log.warn({ msg: 'allocation reversed after the payment was reported to MER', allocationId, invoiceId: a.invoice_id });
    }
    await this.audit.record({ action: 'payment.allocation_reversed', entityType: 'invoice', entityId: a.invoice_id, before: { allocationId, amount: a.amount, kind: a.kind }, metadata: { reason, reportedToMer } });
    return { reportedToMer };
  }

  /**
   * Invoices this payment probably pays: the one whose payment reference matches, then the
   * customer's open invoices in the same currency, oldest due first.
   */
  async suggestions(paymentId: string) {
    const p = await this.payment(paymentId);
    const ref = normalizeReference(p.reference);
    const { trx } = ctx();
    let customerId = p.customer_id;
    let byReference: string | null = null;
    if (ref) {
      const issued = await trx.selectFrom('invoice').select(['id', 'customer_id', 'payment_reference_model', 'payment_reference', 'number']).where('status', '=', 'issued').where('document_type', '=', 'invoice').where('currency', '=', p.currency).execute();
      const hit = issued.find((i) => i.payment_reference && (ref.endsWith(normalizeReference(`${i.payment_reference_model ?? ''}${i.payment_reference}`)) || ref === normalizeReference(i.payment_reference) || ref === normalizeReference(i.number)));
      if (hit && (!customerId || customerId === hit.customer_id)) {
        byReference = hit.id;
        customerId ??= hit.customer_id;
      }
    }
    if (!customerId) return { unapplied: (await this.unapplied(paymentId, p.amount)).toFixed(2), invoices: [] };
    const open = (await this.receivables.balances({ asOf: zagrebToday(), customerId, onlyOpen: true })).filter((b) => b.currency === p.currency && dec(b.open).greaterThan(0));
    open.sort((a, b) => Number(b.invoiceId === byReference) - Number(a.invoiceId === byReference) || a.dueDate.localeCompare(b.dueDate));
    return { unapplied: (await this.unapplied(paymentId, p.amount)).toFixed(2), invoices: open.map((b) => ({ ...b, matchedByReference: b.invoiceId === byReference })) };
  }

  async list(filter: { customerId?: string; unapplied?: boolean }) {
    let q = ctx()
      .trx.selectFrom('payment as p')
      .leftJoin('customer as c', 'c.id', 'p.customer_id')
      .innerJoin('seller_bank_account as b', 'b.id', 'p.seller_bank_account_id')
      .selectAll('p')
      .select(['c.legal_name', 'b.bank'])
      .select((eb) =>
        eb
          .selectFrom('payment_allocation as a')
          .select((e) => e.fn.coalesce(e.fn.sum<string>('a.amount'), e.val('0')).as('s'))
          .whereRef('a.payment_id', '=', 'p.id')
          .where('a.reversed_at', 'is', null)
          .as('allocated'),
      )
      .orderBy('p.received_on', 'desc')
      .orderBy('p.created_at', 'desc')
      .limit(500);
    if (filter.customerId) q = q.where('p.customer_id', '=', filter.customerId);
    const rows = (await q.execute()).map((r) => ({
      id: r.id,
      customerId: r.customer_id,
      customerName: r.legal_name,
      receivedOn: r.received_on,
      amount: r.amount,
      currency: r.currency,
      bank: r.bank,
      payerName: r.payer_name,
      payerIban: r.payer_iban,
      reference: r.reference,
      note: r.note,
      allocated: dec(String(r.allocated ?? '0')).toFixed(2),
      unapplied: r.voided_at ? '0.00' : dec(r.amount).minus(dec(String(r.allocated ?? '0'))).toFixed(2),
      voidedAt: r.voided_at,
      voidReason: r.void_reason,
    }));
    return filter.unapplied ? rows.filter((r) => dec(r.unapplied).greaterThan(0)) : rows;
  }

  /** One payment with its allocations (reversed ones too) and their MER reports. */
  async get(paymentId: string) {
    const [view] = (await this.list({})).filter((r) => r.id === paymentId);
    if (!view) throw new NotFoundError('Payment', paymentId);
    const allocations = await ctx()
      .trx.selectFrom('payment_allocation as a')
      .innerJoin('invoice as i', 'i.id', 'a.invoice_id')
      .leftJoin('mer_payment_report as r', 'r.allocation_id', 'a.id')
      .select(['a.id', 'a.invoice_id', 'i.number', 'a.amount', 'a.created_at', 'a.reversed_at', 'a.reversal_reason', 'r.state as mer_state', 'r.error as mer_error'])
      .where('a.payment_id', '=', paymentId)
      .orderBy('a.created_at')
      .execute();
    return { ...view, allocations: allocations.map((a) => ({ id: a.id, invoiceId: a.invoice_id, number: a.number, amount: a.amount, createdAt: a.created_at, reversedAt: a.reversed_at, reversalReason: a.reversal_reason, merReport: a.mer_state, merError: a.mer_error })) };
  }

  /** Everything that settled one invoice, for the invoice page. */
  async forInvoice(invoiceId: string) {
    const rows = await ctx()
      .trx.selectFrom('payment_allocation as a')
      .leftJoin('payment as p', 'p.id', 'a.payment_id')
      .leftJoin('mer_payment_report as r', 'r.allocation_id', 'a.id')
      .select(['a.id', 'a.kind', 'a.payment_id', 'p.received_on', 'p.reference', 'a.amount', 'a.reason', 'a.created_at', 'a.reversed_at', 'a.reversal_reason', 'r.state as mer_state', 'r.error as mer_error'])
      .where('a.invoice_id', '=', invoiceId)
      .orderBy('a.created_at')
      .execute();
    return rows.map((a) => ({ id: a.id, kind: a.kind, paymentId: a.payment_id, receivedOn: a.received_on, reference: a.reference, amount: a.amount, reason: a.reason, createdAt: a.created_at, reversedAt: a.reversed_at, reversalReason: a.reversal_reason, merReport: a.mer_state, merError: a.mer_error }));
  }

  /** When an invoice is fully settled, its open WHT gross-up claim is paid too. */
  async afterSettlement(invoiceId: string): Promise<void> {
    const b = await this.receivables.balance(invoiceId);
    if (!dec(b.open).lessThanOrEqualTo(0) || !b.whtClaim || b.whtClaim.status === 'written_off') return;
    await ctx().trx.updateTable('wht_claim').set({ status: 'paid', resolved_at: new Date() }).where('id', '=', b.whtClaim.id).execute();
    await this.audit.record({ action: 'wht_claim.paid', entityType: 'invoice', entityId: invoiceId, after: { claimId: b.whtClaim.id } });
  }

  private async queueMerReport(allocationId: string, invoiceId: string): Promise<void> {
    const c = ctx();
    const mer = await c.trx.selectFrom('mer_document').select('invoice_id').where('invoice_id', '=', invoiceId).executeTakeFirst();
    if (!mer) return; // not a Croatian e-invoice: nothing to report
    await c.trx.insertInto('mer_payment_report').values({ tenant_id: c.tenantId, allocation_id: allocationId, invoice_id: invoiceId }).execute();
    await this.outbox.enqueue('mer.mark_paid', { type: 'payment_allocation', id: allocationId }, {});
  }

  private async unapplied(paymentId: string, amount: string) {
    const r = await ctx()
      .trx.selectFrom('payment_allocation')
      .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('amount'), eb.val('0')).as('s'))
      .where('payment_id', '=', paymentId)
      .where('reversed_at', 'is', null)
      .executeTakeFirstOrThrow();
    return dec(amount).minus(dec(String(r.s)));
  }

  private async payment(id: string, lock = false) {
    let q = ctx().trx.selectFrom('payment').selectAll().where('id', '=', id);
    if (lock) q = q.forUpdate();
    const p = await q.executeTakeFirst();
    if (!p) throw new NotFoundError('Payment', id);
    return p;
  }
}

function userId(): string | null {
  const c = ctx();
  return c.actor.type === 'user' ? c.actor.id : null;
}
