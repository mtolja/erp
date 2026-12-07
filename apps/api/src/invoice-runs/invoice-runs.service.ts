import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { isBillingMonth, monthPeriod } from '@erp/domain';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import { InvoiceRunBuilder, type Problem } from './invoice-run.builder.js';

export interface InvoiceSummary {
  id: string;
  groupId: string;
  kind: string;
  status: string;
  customerId: string;
  customerName: string;
  contractNumber: string | null;
  number: string | null;
  currency: string;
  lineNetTotal: string;
  taxTotal: string;
  grandTotal: string;
  problems: Problem[];
}

export interface RunView {
  id: string;
  billingMonth: string;
  invoiceDate: string;
  status: string;
  calculatedAt: Date;
  approvalId: string | null;
  finalizedAt: Date | null;
  blocking: number;
  warnings: number;
  invoices: InvoiceSummary[];
}

/**
 * Invoice runs: create one for a billing month, recalculate it after fixing source data, cancel
 * it. Approval and finalization are in InvoiceRunFinalizer. Users never edit generated lines
 * (spec §4.4): they fix the contract, catalogue or customer and recalculate.
 */
@Injectable()
export class InvoiceRunsService {
  constructor(
    private readonly builder: InvoiceRunBuilder,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<Omit<RunView, 'invoices'>[]> {
    const runs = await ctx().trx.selectFrom('invoice_run').selectAll().orderBy('billing_month', 'desc').orderBy('created_at', 'desc').limit(200).execute();
    const out = [];
    for (const r of runs) {
      const { invoices: _i, ...rest } = await this.view(r.id);
      out.push(rest);
    }
    return out;
  }

  async create(billingMonth: string, invoiceDate: string): Promise<RunView> {
    const c = ctx();
    if (!isBillingMonth(billingMonth)) throw new ValidationError('Use a month like 2026-11', undefined, 'bad_month');
    // An invoice for a month is dated in or after that month; a date before it would precede the service it bills.
    if (invoiceDate < monthPeriod(billingMonth).start) throw new ValidationError(`The invoice date must not be before ${monthPeriod(billingMonth).start}`, undefined, 'invoice_date_early');
    const live = await c.trx.selectFrom('invoice_run').select(['id', 'status']).where('billing_month', '=', billingMonth).where('status', '<>', 'cancelled').executeTakeFirst();
    if (live) throw new ConflictError(`There is already a ${live.status} run for ${billingMonth}`, 'run_exists', { runId: live.id });
    const run = await c.trx
      .insertInto('invoice_run')
      .values({ tenant_id: c.tenantId, billing_month: billingMonth, invoice_date: invoiceDate, created_by: c.actor.type === 'user' ? c.actor.id : null })
      .returning('id')
      .executeTakeFirstOrThrow();
    const result = await this.builder.build(run.id, billingMonth, invoiceDate);
    await this.audit.record({ action: 'invoice_run.calculated', entityType: 'invoice_run', entityId: run.id, after: { billingMonth, invoiceDate, ...result } });
    return this.view(run.id);
  }

  /** Throw the previews away and build them again from the current source data. */
  async recalculate(runId: string, invoiceDate?: string): Promise<RunView> {
    const run = await this.row(runId);
    if (run.status !== 'calculated') throw new ConflictError(`A ${run.status} run cannot be recalculated${run.status === 'pending_approval' ? '; cancel the approval request first' : ''}`, 'run_locked');
    const date = invoiceDate ?? run.invoice_date;
    if (date < monthPeriod(run.billing_month).start) throw new ValidationError(`The invoice date must not be before ${monthPeriod(run.billing_month).start}`, undefined, 'invoice_date_early');
    const { trx } = ctx();
    await trx.deleteFrom('invoice').where('run_id', '=', runId).where('status', '=', 'preview').execute();
    // calculated_at uses the database clock, the same one audit events use (staleness check before approval).
    await trx.updateTable('invoice_run').set({ invoice_date: date, calculated_at: sql<Date>`now()` }).where('id', '=', runId).execute();
    const result = await this.builder.build(runId, run.billing_month, date);
    await this.audit.record({ action: 'invoice_run.recalculated', entityType: 'invoice_run', entityId: runId, after: { invoiceDate: date, ...result } });
    return this.view(runId);
  }

  async cancel(runId: string): Promise<RunView> {
    const run = await this.row(runId);
    if (run.status !== 'calculated') throw new ConflictError(`A ${run.status} run cannot be cancelled`, 'run_locked');
    const { trx } = ctx();
    await trx.deleteFrom('invoice').where('run_id', '=', runId).where('status', '=', 'preview').execute();
    await trx.updateTable('invoice_run').set({ status: 'cancelled' }).where('id', '=', runId).execute();
    await this.audit.record({ action: 'invoice_run.cancelled', entityType: 'invoice_run', entityId: runId });
    return this.view(runId);
  }

  async view(runId: string): Promise<RunView> {
    const run = await this.row(runId);
    const rows = await ctx()
      .trx.selectFrom('invoice')
      .innerJoin('customer', 'customer.id', 'invoice.customer_id')
      .select(['invoice.id', 'invoice.group_id', 'invoice.kind', 'invoice.status', 'invoice.customer_id', 'customer.legal_name', 'invoice.contract_number', 'invoice.currency', 'invoice.line_net_total', 'invoice.tax_total', 'invoice.grand_total', 'invoice.problems', 'invoice.number'])
      .where('invoice.run_id', '=', runId)
      .orderBy('customer.legal_name')
      .orderBy('invoice.contract_number')
      .orderBy('invoice.kind', 'desc')
      .execute();
    const invoices = rows.map((r) => ({
      id: r.id,
      groupId: r.group_id,
      kind: r.kind,
      status: r.status,
      customerId: r.customer_id,
      customerName: r.legal_name,
      contractNumber: r.contract_number,
      number: r.number,
      currency: r.currency,
      lineNetTotal: r.line_net_total,
      taxTotal: r.tax_total,
      grandTotal: r.grand_total,
      problems: r.problems as Problem[],
    }));
    // A problem shared by a split group is stored on both documents; count it once per group.
    const unique = (severity: string) => new Set(invoices.flatMap((i) => i.problems.filter((p) => p.severity === severity).map((p) => `${i.groupId}|${p.code}|${p.message}`))).size;
    return {
      id: run.id,
      billingMonth: run.billing_month,
      invoiceDate: run.invoice_date,
      status: run.status,
      calculatedAt: run.calculated_at,
      approvalId: run.approval_id,
      finalizedAt: run.finalized_at,
      blocking: unique('block'),
      warnings: unique('warn'),
      invoices,
    };
  }

  async row(runId: string) {
    const r = await ctx().trx.selectFrom('invoice_run').selectAll().where('id', '=', runId).executeTakeFirst();
    if (!r) throw new NotFoundError('Invoice run', runId);
    return r;
  }
}
