import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import { NumberingService } from '../numbering/numbering.service.js';
import type { Problem } from './invoice-run.builder.js';
import { InvoiceRunsService } from './invoice-runs.service.js';
import { InvoicesService } from './invoices.service.js';
import { canonicalJson, snapshotHash } from './snapshot.js';

export const INVOICE_RUN_FINALIZE = 'invoice_run.finalize';

/** Spec §4.4 step 3: maker-checker before invoices are issued. */
const APPROVERS = ['finance_approver', 'org_owner'];

/** Changes to these records after the preview was calculated make the preview stale. */
const SOURCE_ENTITIES = ['contract', 'customer', 'catalog_item', 'tax_rule_set', 'seller_bank_account', 'numbering_config', 'legal_entity'];

type FinalizePayload = { runId: string; billingMonth: string; calculatedAt: string; invoices: number; totals: Record<string, string> };

/**
 * Approval and finalization of an invoice run (spec §4.4 steps 3-4). On approval, in one
 * transaction: every invoice of the run gets the next gap-free number and its payment reference,
 * its complete content is frozen as a hashed snapshot, the billed contract lines and charges are
 * marked, and an outbox entry hands each invoice to delivery. If anything fails, nothing is issued.
 */
@Injectable()
export class InvoiceRunFinalizer implements OnModuleInit {
  private readonly log = new Logger(InvoiceRunFinalizer.name);

  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly runs: InvoiceRunsService,
    private readonly invoices: InvoicesService,
    private readonly numbering: NumberingService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<FinalizePayload>(INVOICE_RUN_FINALIZE, {
      approverRoles: APPROVERS,
      apply: (p, req) => this.finalize(p, req),
      onClosed: async (p, _req, outcome) => {
        await ctx().trx.updateTable('invoice_run').set({ status: 'calculated' }).where('id', '=', p.runId).where('status', '=', 'pending_approval').execute();
        await this.audit.record({ action: `invoice_run.approval_${outcome}`, entityType: 'invoice_run', entityId: p.runId });
      },
    });
  }

  async requestApproval(runId: string, reason: string): Promise<ApprovalRequestView> {
    const run = await this.runs.row(runId);
    if (run.status !== 'calculated') throw new ConflictError(`A ${run.status} run cannot be sent for approval`, 'run_locked');
    const view = await this.runs.view(runId);
    if (view.invoices.length === 0) throw new ValidationError('The run has no invoices', undefined, 'run_empty');
    if (view.blocking > 0) throw new ValidationError(`The run has ${view.blocking} blocker(s); fix the source and recalculate first`, undefined, 'run_blocked');
    await this.assertNotStale(run.id, run.calculated_at);
    const totals: Record<string, string> = {};
    for (const i of view.invoices) totals[i.currency] = addDecimal(totals[i.currency] ?? '0.00', i.grandTotal);
    const req = await this.approvals.request({
      kind: INVOICE_RUN_FINALIZE,
      entityType: 'invoice_run',
      entityId: runId,
      payload: { runId, billingMonth: run.billing_month, calculatedAt: run.calculated_at.toISOString(), invoices: view.invoices.length, totals },
      reason,
    });
    await ctx().trx.updateTable('invoice_run').set({ status: 'pending_approval', approval_id: req.id }).where('id', '=', runId).execute();
    return req;
  }

  private async finalize(p: FinalizePayload, req: ApprovalRequestView): Promise<void> {
    const c = ctx();
    const run = await c.trx.selectFrom('invoice_run').selectAll().where('id', '=', p.runId).forUpdate().executeTakeFirstOrThrow();
    if (run.status !== 'pending_approval') throw new ConflictError(`The run is ${run.status}`, 'run_locked');
    if (run.calculated_at.toISOString() !== p.calculatedAt) throw new ConflictError('The run was recalculated after this request; request approval again', 'run_changed');
    await this.assertNotStale(run.id, run.calculated_at);

    const previews = await c.trx
      .selectFrom('invoice')
      .innerJoin('customer', 'customer.id', 'invoice.customer_id')
      .select(['invoice.id', 'invoice.problems', 'invoice.invoice_date'])
      // Number order: customer, contract, then services before licences, so a group gets consecutive numbers.
      .where('invoice.run_id', '=', run.id)
      .where('invoice.status', '=', 'preview')
      .orderBy('customer.legal_name')
      .orderBy('invoice.contract_number')
      .orderBy('invoice.kind', 'desc')
      .execute();
    if ((previews as { problems: unknown }[]).some((i) => (i.problems as Problem[]).some((x) => x.severity === 'block'))) {
      throw new ValidationError('The run has blockers', undefined, 'run_blocked');
    }

    const issuedBy = req.requestedBy;
    const approver = c.actor.type === 'user' ? c.actor.id : null;
    for (const inv of previews) {
      const n = await this.numbering.allocate(inv.invoice_date);
      const snapshot = await this.buildSnapshot(inv.id, n, { requestedBy: issuedBy, approvedBy: approver, approvalId: req.id });
      await c.trx
        .updateTable('invoice')
        .set({
          status: 'issued',
          seq: n.seq,
          number_year: n.year,
          number: n.number,
          payment_reference_model: n.referenceModel,
          payment_reference: n.reference,
          snapshot: canonicalJson(snapshot),
          snapshot_hash: snapshotHash(snapshot),
          issued_at: new Date(),
          issued_by: approver,
        })
        .where('id', '=', inv.id)
        .execute();
      await this.markSourcesBilled(inv.id);
      await c.trx.insertInto('outbox').values({ tenant_id: c.tenantId, topic: 'invoice.issued', aggregate_type: 'invoice', aggregate_id: inv.id, payload: JSON.stringify({ number: n.number }) }).execute();
      await this.audit.record({ action: 'invoice.issued', entityType: 'invoice', entityId: inv.id, after: { number: n.number, paymentReference: `${n.referenceModel} ${n.reference}`, snapshotHash: snapshotHash(snapshot) }, metadata: { runId: run.id, approvalId: req.id } });
    }
    await c.trx.updateTable('invoice_run').set({ status: 'finalized', finalized_at: new Date() }).where('id', '=', run.id).execute();
    await this.audit.record({ action: 'invoice_run.finalized', entityType: 'invoice_run', entityId: run.id, after: { invoices: previews.length }, metadata: { approvalId: req.id } });
    this.log.log({ msg: 'invoice run finalized', runId: run.id, invoices: previews.length });
  }

  /**
   * Everything a printed or e-invoice needs, frozen at issue: seller, buyer, bank account, lines,
   * tax decisions, totals and wording. PDFs and UBL are generated from this, never from live data.
   */
  private async buildSnapshot(invoiceId: string, n: { number: string; referenceModel: string; reference: string; seq: number; year: number }, approval: { requestedBy: string; approvedBy: string | null; approvalId: string }) {
    const { trx } = ctx();
    const inv = await this.invoices.get(invoiceId);
    const seller = await trx.selectFrom('legal_entity').selectAll().executeTakeFirstOrThrow();
    const customer = await trx.selectFrom('customer').selectAll().where('id', '=', inv.customerId).executeTakeFirstOrThrow();
    const bank = customer.receiving_bank_account_id ? await trx.selectFrom('seller_bank_account').select(['bank', 'iban', 'bic']).where('id', '=', customer.receiving_bank_account_id).executeTakeFirst() : undefined;
    const account = await trx.selectFrom('billing_account').select(['code', 'name']).where('id', '=', (await trx.selectFrom('invoice').select('billing_account_id').where('id', '=', invoiceId).executeTakeFirstOrThrow()).billing_account_id).executeTakeFirstOrThrow();
    const { problems: _p, runId: _r, status: _s, issuedAt: _i, snapshotHash: _h, ...document } = inv;
    return {
      schema: 'erp.invoice.snapshot/1',
      ...document,
      number: n.number,
      sequence: { year: n.year, seq: n.seq },
      paymentReference: { model: n.referenceModel, reference: n.reference },
      seller: { name: seller.name, oib: seller.oib, vatId: seller.vat_id, street: seller.street, postalCode: seller.postal_code, city: seller.city, country: seller.country, email: seller.email },
      sellerBankAccount: bank ?? null,
      buyer: { number: customer.number, legalName: customer.legal_name, country: customer.country, oib: customer.oib, vatId: customer.vat_id, taxId: customer.tax_id, street: customer.street, postalCode: customer.postal_code, city: customer.city, deliveryRoute: customer.delivery_route, viesStatus: customer.vies_status, viesReference: customer.vies_reference },
      billingAccount: account,
      approval,
    };
  }

  private async markSourcesBilled(invoiceId: string): Promise<void> {
    const { trx } = ctx();
    const lines = await trx.selectFrom('invoice_line').select(['contract_line_id', 'one_time_charge_id', 'service_period_end']).where('invoice_id', '=', invoiceId).execute();
    for (const l of lines) {
      if (l.contract_line_id) {
        await trx
          .updateTable('contract_line')
          .set({ billed_through: l.service_period_end })
          .where('id', '=', l.contract_line_id)
          .where((eb) => eb.or([eb('billed_through', 'is', null), eb('billed_through', '<', l.service_period_end)]))
          .execute();
      }
      if (l.one_time_charge_id) await trx.updateTable('one_time_charge').set({ invoiced_at: new Date() }).where('id', '=', l.one_time_charge_id).execute();
    }
  }

  /** Refuse to issue from a preview older than the latest change to its sources (read from the audit trail). */
  private async assertNotStale(runId: string, calculatedAt: Date): Promise<void> {
    const change = await ctx()
      .trx.selectFrom('audit_event')
      .select(['action', 'occurred_at'])
      .where('entity_type', 'in', SOURCE_ENTITIES)
      .where('occurred_at', '>', calculatedAt)
      .orderBy('occurred_at')
      .executeTakeFirst();
    if (change) throw new ConflictError(`Source data changed after the run was calculated (${change.action}); recalculate the run first`, 'run_stale', { runId });
  }
}

/** Adds two non-negative decimal strings with 2 places, using integer cents. */
function addDecimal(a: string, b: string): string {
  const cents = (v: string) => {
    const neg = v.startsWith('-');
    const [i = '0', f = ''] = v.replace('-', '').split('.');
    const c = BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
    return neg ? -c : c;
  };
  const sum = cents(a) + cents(b);
  const abs = sum < 0n ? -sum : sum;
  return `${sum < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}
