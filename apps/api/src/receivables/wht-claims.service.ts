import { Injectable, type OnModuleInit } from '@nestjs/common';
import { dec } from '@erp/domain';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import { PaymentsService } from './payments.service.js';
import { ReceivablesService } from './receivables.service.js';

export const RECEIVABLE_WRITE_OFF = 'receivable.write_off';
/** Writing off money the customer owes is a finance decision, never the requester's own. */
const WRITE_OFF_APPROVERS = ['finance_approver', 'org_owner'];

type WriteOffPayload = { invoiceId: string; amount: string; whtClaimId: string | null };

/**
 * Customer-side WHT (spec §4.5.3 v2). Customers pay the full invoice and any WHT on top, so a short
 * payment they attribute to WHT is a **gross-up claim** against them, not a tax credit:
 * claimed → paid (the rest arrives) / disputed / written off (finance approval).
 * Write-offs of small differences (bank charges, rounding) use the same approval.
 */
@Injectable()
export class WhtClaimsService implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly receivables: ReceivablesService,
    private readonly payments: PaymentsService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<WriteOffPayload>(RECEIVABLE_WRITE_OFF, {
      approverRoles: WRITE_OFF_APPROVERS,
      validate: (p) => this.checkWriteOff(p),
      apply: async (p, req) => {
        await ctx().trx.selectFrom('invoice').select('id').where('id', '=', p.invoiceId).forUpdate().execute();
        await this.checkWriteOff(p);
        const c = ctx();
        const row = await c.trx
          .insertInto('payment_allocation')
          .values({ tenant_id: c.tenantId, kind: 'write_off', invoice_id: p.invoiceId, amount: p.amount, reason: req.reason, approval_id: req.id, created_by: req.requestedBy })
          .returning('id')
          .executeTakeFirstOrThrow();
        if (p.whtClaimId) await c.trx.updateTable('wht_claim').set({ status: 'written_off', resolved_at: new Date() }).where('id', '=', p.whtClaimId).execute();
        else await this.payments.afterSettlement(p.invoiceId);
        await this.audit.record({ action: 'receivable.written_off', entityType: 'invoice', entityId: p.invoiceId, after: { allocationId: row.id, amount: p.amount, whtClaimId: p.whtClaimId }, metadata: { approvalId: req.id, reason: req.reason } });
      },
    });
  }

  /** Record that the customer withheld part of the invoice as WHT. */
  async create(invoiceId: string, amount: string, note: string | null): Promise<{ id: string }> {
    const c = ctx();
    const b = await this.receivables.balance(invoiceId);
    if (b.whtClaim) throw new ConflictError('This invoice already has an open WHT claim', 'claim_exists');
    if (dec(amount).greaterThan(dec(b.open))) throw new ValidationError(`The claim cannot exceed the open balance (${b.open} ${b.currency})`, undefined, 'claim_too_large');
    const row = await c.trx.insertInto('wht_claim').values({ tenant_id: c.tenantId, invoice_id: invoiceId, amount, note, created_by: c.actor.type === 'user' ? c.actor.id : null }).returning('id').executeTakeFirstOrThrow();
    await this.audit.record({ action: 'wht_claim.created', entityType: 'invoice', entityId: invoiceId, after: { claimId: row.id, amount, note } });
    return row;
  }

  /** The customer disputes the claim (or the claim is back to normal after a dispute). */
  async setDisputed(claimId: string, disputed: boolean, note: string): Promise<void> {
    const claim = await this.claim(claimId);
    const from = disputed ? 'claimed' : 'disputed';
    if (claim.status !== from) throw new ConflictError(`The claim is ${claim.status}`, 'claim_state');
    await ctx().trx.updateTable('wht_claim').set({ status: disputed ? 'disputed' : 'claimed', note }).where('id', '=', claimId).execute();
    await this.audit.record({ action: disputed ? 'wht_claim.disputed' : 'wht_claim.undisputed', entityType: 'invoice', entityId: claim.invoice_id, after: { claimId, note } });
  }

  /** Ask finance to write off an amount: an open WHT claim, or a small difference on an invoice. */
  async requestWriteOff(input: { invoiceId: string; amount: string; whtClaimId: string | null; reason: string }): Promise<ApprovalRequestView> {
    const { reason, ...payload } = input;
    await this.checkWriteOff(payload);
    return this.approvals.request({ kind: RECEIVABLE_WRITE_OFF, entityType: 'invoice', entityId: input.invoiceId, payload, reason });
  }

  async list(filter: { status?: string }) {
    let q = ctx()
      .trx.selectFrom('wht_claim as w')
      .innerJoin('invoice as i', 'i.id', 'w.invoice_id')
      .innerJoin('customer as c', 'c.id', 'i.customer_id')
      .selectAll('w')
      .select(['i.number', 'i.currency', 'c.id as customer_id', 'c.legal_name', 'c.country'])
      .orderBy('w.created_at', 'desc');
    if (filter.status) q = q.where('w.status', '=', filter.status as 'claimed');
    return (await q.execute()).map((w) => ({ id: w.id, invoiceId: w.invoice_id, number: w.number, customerId: w.customer_id, customerName: w.legal_name, country: w.country, amount: w.amount, currency: w.currency, status: w.status, note: w.note, createdAt: w.created_at, resolvedAt: w.resolved_at }));
  }

  private async checkWriteOff(p: WriteOffPayload): Promise<void> {
    const b = await this.receivables.balance(p.invoiceId);
    if (!dec(p.amount).greaterThan(0)) throw new ValidationError('The amount must be more than zero', undefined, 'invalid_amount');
    if (dec(p.amount).greaterThan(dec(b.open))) throw new ValidationError(`Only ${b.open} ${b.currency} is open on invoice ${b.number}`, undefined, 'over_allocation');
    if (p.whtClaimId) {
      const claim = await this.claim(p.whtClaimId);
      if (claim.invoice_id !== p.invoiceId) throw new ValidationError('The claim belongs to another invoice', undefined, 'claim_mismatch');
      if (!['claimed', 'disputed'].includes(claim.status)) throw new ConflictError(`The claim is ${claim.status}`, 'claim_state');
    }
  }

  private async claim(id: string) {
    const claim = await ctx().trx.selectFrom('wht_claim').selectAll().where('id', '=', id).executeTakeFirst();
    if (!claim) throw new NotFoundError('WHT claim', id);
    return claim;
  }
}
