import { Injectable, type OnModuleInit } from '@nestjs/common';
import { checkNumberingConfig, DEFAULT_NUMBERING, formatInvoiceNumber, formatPaymentReference, type NumberingConfig } from '@erp/domain';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';

export const NUMBERING_CHANGE = 'numbering.change';

/** Spec §4.4 v2: a format change takes effect only after the tax-compliance owner approves it. */
const APPROVERS = ['tax_manager', 'org_owner'];

type ChangePayload = NumberingConfig & { validFrom: string } & Record<string, unknown>;

export interface AllocatedNumber {
  year: number;
  seq: number;
  number: string;
  referenceModel: string;
  reference: string;
}

/**
 * Invoice numbers and payment references. `allocate` must run inside the transaction that issues
 * the document: it locks the year's sequence row, so numbers are strictly sequential and a
 * rolled-back finalization gives its numbers back (no gaps).
 */
@Injectable()
export class NumberingService implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<ChangePayload>(NUMBERING_CHANGE, {
      approverRoles: APPROVERS,
      validate: (p) => this.checkChange(p),
      apply: async (p, req) => {
        await this.checkChange(p);
        const c = ctx();
        await c.trx
          .insertInto('numbering_config')
          .values({ tenant_id: c.tenantId, valid_from: p.validFrom, number_format: p.numberFormat, premises: p.premises, device: p.device, reference_model: p.referenceModel, reference_format: p.referenceFormat, approval_id: req.id })
          .execute();
        await this.audit.record({ action: 'numbering.changed', entityType: 'numbering_config', entityId: null, before: req.currentValue, after: p, metadata: { approvalId: req.id } });
      },
    });
  }

  async configOn(date: string): Promise<NumberingConfig & { validFrom: string | null }> {
    const row = await ctx().trx.selectFrom('numbering_config').selectAll().where('valid_from', '<=', date).orderBy('valid_from', 'desc').executeTakeFirst();
    if (!row) return { ...DEFAULT_NUMBERING, validFrom: null };
    return { validFrom: row.valid_from, numberFormat: row.number_format, premises: row.premises, device: row.device, referenceModel: row.reference_model, referenceFormat: row.reference_format };
  }

  async history() {
    const rows = await ctx().trx.selectFrom('numbering_config').selectAll().orderBy('valid_from', 'desc').execute();
    return {
      default: DEFAULT_NUMBERING,
      versions: rows.map((r) => ({ validFrom: r.valid_from, numberFormat: r.number_format, premises: r.premises, device: r.device, referenceModel: r.reference_model, referenceFormat: r.reference_format, approvalId: r.approval_id })),
      lastIssued: await ctx().trx.selectFrom('invoice').select(['number', 'invoice_date', 'payment_reference_model', 'payment_reference']).where('status', '=', 'issued').orderBy('issued_at', 'desc').orderBy('seq', 'desc').executeTakeFirst(),
    };
  }

  async requestChange(input: ChangePayload & { reason: string }): Promise<ApprovalRequestView> {
    const { reason, ...payload } = input;
    await this.checkChange(payload);
    const current = await this.configOn(payload.validFrom);
    return this.approvals.request({ kind: NUMBERING_CHANGE, entityType: 'numbering_config', entityId: null, payload, currentValue: { ...current }, reason });
  }

  /** Take the next number of the invoice date's year and format number and reference with the config in force. */
  async allocate(invoiceDate: string): Promise<AllocatedNumber> {
    const c = ctx();
    const year = Number(invoiceDate.slice(0, 4));
    await c.trx.insertInto('document_sequence').values({ tenant_id: c.tenantId, year }).onConflict((oc) => oc.columns(['tenant_id', 'year']).doNothing()).execute();
    const row = await c.trx.selectFrom('document_sequence').select('last_seq').where('year', '=', year).forUpdate().executeTakeFirstOrThrow();
    const seq = row.last_seq + 1;
    await c.trx.updateTable('document_sequence').set({ last_seq: seq }).where('year', '=', year).execute();
    const config = await this.configOn(invoiceDate);
    return { year, seq, number: formatInvoiceNumber(config, { seq, invoiceDate }), referenceModel: config.referenceModel, reference: formatPaymentReference(config, { seq, invoiceDate }) };
  }

  private async checkChange(p: ChangePayload): Promise<void> {
    const problems = checkNumberingConfig(p);
    if (problems.length) throw new ValidationError('The numbering format is not valid', problems.map((message) => ({ message })), 'invalid_numbering');
    const { trx } = ctx();
    const latest = await trx.selectFrom('numbering_config').select('valid_from').orderBy('valid_from', 'desc').executeTakeFirst();
    if (latest && p.validFrom <= latest.valid_from) throw new ValidationError(`A new format must start after ${latest.valid_from}, when the current one started`, undefined, 'version_order');
    // Issued numbers are never renumbered, so a new format cannot start on or before the last issued invoice date.
    const issued = await trx.selectFrom('invoice').select('invoice_date').where('status', '=', 'issued').orderBy('invoice_date', 'desc').executeTakeFirst();
    if (issued && p.validFrom <= issued.invoice_date) throw new ValidationError(`Invoices are already issued up to ${issued.invoice_date}; the new format must start after that`, undefined, 'already_issued');
  }
}
