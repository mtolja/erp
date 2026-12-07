import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import { NumberingService } from '../numbering/numbering.service.js';
import type { Problem } from './invoice-run.builder.js';
import { InvoiceRunsService } from './invoice-runs.service.js';
import { InvoiceSnapshotBuilder } from './invoice-snapshot.builder.js';
import { canonicalJson, snapshotHash } from './snapshot.js';

export const INVOICE_RUN_FINALIZE = 'invoice_run.finalize';

/** Spec §4.4 step 3: maker-checker before invoices are issued. */
const APPROVERS = ['finance_approver', 'org_owner'];

/** Changes to these records after the preview was calculated make the preview stale. */
const SOURCE_ENTITIES = ['contract', 'meter', 'customer', 'catalog_item', 'tax_rule_set', 'seller_bank_account', 'numbering_config', 'legal_entity', 'document_template'];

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
    private readonly snapshots: InvoiceSnapshotBuilder,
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
      const snapshot = await this.snapshots.build(inv.id, n, { requestedBy: issuedBy, approvedBy: approver, approvalId: req.id });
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

  private async markSourcesBilled(invoiceId: string): Promise<void> {
    const { trx } = ctx();
    const lines = await trx.selectFrom('invoice_line').select(['id', 'contract_line_id', 'one_time_charge_id', 'contract_usage_line_id', 'usage_record_count', 'service_period_end']).where('invoice_id', '=', invoiceId).execute();
    for (const l of lines) {
      if (l.contract_usage_line_id) await this.markUsageBilled(l);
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

  /**
   * Usage records become final evidence of the line that billed them. The count is checked against
   * the preview: if it differs, the records changed after calculation and the run must be recalculated.
   */
  private async markUsageBilled(l: { id: string; contract_usage_line_id: string | null; usage_record_count: number | null; service_period_end: string }): Promise<void> {
    const { trx } = ctx();
    if (l.usage_record_count !== null) {
      const marked = await trx.updateTable('usage_record').set({ billed_at: new Date() }).where('invoice_line_id', '=', l.id).where('billed_at', 'is', null).where('state', '=', 'accepted').executeTakeFirst();
      if (Number(marked.numUpdatedRows) !== l.usage_record_count) {
        throw new ConflictError(`Usage records changed after the run was calculated (expected ${l.usage_record_count}, found ${marked.numUpdatedRows}); recalculate the run first`, 'usage_changed');
      }
    }
    await trx
      .updateTable('contract_usage_line')
      .set({ billed_through: l.service_period_end })
      .where('id', '=', l.contract_usage_line_id!)
      .where((eb) => eb.or([eb('billed_through', 'is', null), eb('billed_through', '<', l.service_period_end)]))
      .execute();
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
