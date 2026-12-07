import { Injectable, type OnModuleInit } from '@nestjs/common';
import { dayBefore } from '@erp/domain';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import { ContractCharges } from './contract-charges.js';
import type { Amendment } from './contracts.schemas.js';
import { checkWithinContract, ContractsService, type ContractRow } from './contracts.service.js';

export const CONTRACT_ACTIVATE = 'contract.activate';
export const CONTRACT_AMEND = 'contract.amend';

/** Contracts set what customers are billed, so a second person approves them (spec §3 maker-checker). */
const APPROVERS = ['finance_approver', 'org_owner'];

type ActivatePayload = { contractId: string; number: string };
type AmendPayload = { contractId: string; changes: Amendment[] };

/**
 * Activation of a draft contract and amendments to an active one. Both are maker-checker requests.
 *
 * Changes never rewrite an invoiced period. Until the commercial policy for mid-period changes is
 * decided (gap review H5, question Q6), a change may only take effect after the last invoiced day;
 * anything earlier is a correction (credit note) on the issued invoice.
 */
@Injectable()
export class ContractChangeRequests implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly contracts: ContractsService,
    private readonly charges: ContractCharges,
  ) {}

  onModuleInit(): void {
    this.approvals.register<ActivatePayload>(CONTRACT_ACTIVATE, {
      approverRoles: APPROVERS,
      validate: (p) => this.checkActivation(p.contractId),
      apply: async (p, req) => {
        await this.checkActivation(p.contractId);
        await ctx().trx.updateTable('contract').set({ status: 'active', approval_id: req.id }).where('id', '=', p.contractId).execute();
        await this.audit.record({ action: 'contract.activated', entityType: 'contract', entityId: p.contractId, after: { status: 'active' }, metadata: { approvalId: req.id } });
      },
    });
    this.approvals.register<AmendPayload>(CONTRACT_AMEND, {
      approverRoles: APPROVERS,
      validate: async (p) => {
        const contract = await this.activeContract(p.contractId);
        for (const change of p.changes) await this.check(contract, change);
      },
      apply: async (p, req) => {
        const contract = await this.activeContract(p.contractId);
        for (const change of p.changes) await this.applyChange(contract, change);
        await this.audit.record({ action: 'contract.amended', entityType: 'contract', entityId: p.contractId, after: { changes: p.changes }, metadata: { approvalId: req.id } });
      },
    });
  }

  async requestActivation(contractId: string, reason: string): Promise<ApprovalRequestView> {
    const contract = await this.contracts.row(contractId);
    return this.approvals.request({ kind: CONTRACT_ACTIVATE, entityType: 'contract', entityId: contractId, payload: { contractId, number: contract.number }, currentValue: { status: contract.status }, reason });
  }

  async requestAmendment(contractId: string, changes: Amendment[], reason: string): Promise<ApprovalRequestView> {
    const contract = await this.contracts.row(contractId);
    return this.approvals.request({ kind: CONTRACT_AMEND, entityType: 'contract', entityId: contractId, payload: { contractId, number: contract.number, changes }, currentValue: null, reason });
  }

  private async checkActivation(contractId: string): Promise<void> {
    const contract = await this.contracts.row(contractId);
    if (contract.status !== 'draft') throw new ConflictError('Only a draft contract can be activated', 'contract_not_draft');
    const customer = await ctx().trx.selectFrom('customer').select(['status', 'legal_name']).where('id', '=', contract.customer_id).executeTakeFirstOrThrow();
    if (customer.status !== 'active') throw new ValidationError(`${customer.legal_name} is blocked`, undefined, 'customer_blocked');
    const [lines, charges, usage] = await Promise.all([this.contracts.lines(contractId), this.contracts.charges(contractId), this.contracts.usageLines(contractId)]);
    if (lines.length + charges.length + usage.length === 0) throw new ValidationError('Add at least one subscription line, usage line or one-time charge before activating', undefined, 'contract_empty');
    const problems = await this.charges.activationProblems(contractId);
    if (problems.length) throw new ValidationError('The contract cannot be billed yet', problems, 'contract_not_billable');
  }

  private async activeContract(id: string): Promise<ContractRow> {
    const c = await this.contracts.row(id);
    if (c.status !== 'active') throw new ConflictError('Amendments are for active contracts; edit the draft directly', 'contract_not_active');
    return c;
  }

  /** The last invoiced day across the contract's lines, or null if nothing is invoiced yet. */
  private async billedThrough(contractId: string): Promise<string | null> {
    const lines = await this.contracts.lines(contractId);
    return lines.reduce<string | null>((max, l) => (l.billed_through && (!max || l.billed_through > max) ? l.billed_through : max), null);
  }

  private async afterInvoiced(contract: ContractRow, date: string, what: string): Promise<void> {
    const billed = await this.billedThrough(contract.id);
    if (billed && date <= billed) {
      throw new ValidationError(`${what} must take effect after ${billed}, the last invoiced day; for an earlier date issue a credit note on the invoice`, undefined, 'already_invoiced');
    }
  }

  /** A usage item already billed for a month cannot get a new usage line starting inside that month. */
  private async afterUsageBilled(contract: ContractRow, itemId: string, date: string, what: string): Promise<void> {
    const rows = await ctx().trx.selectFrom('contract_usage_line').select('billed_through').where('contract_id', '=', contract.id).where('item_id', '=', itemId).execute();
    const billed = rows.reduce<string | null>((m, r) => (r.billed_through && (!m || r.billed_through > m) ? r.billed_through : m), null);
    if (billed && date <= billed) throw new ValidationError(`${what} must start after ${billed}, the last invoiced usage day for this item`, undefined, 'already_invoiced');
  }

  private async line(contract: ContractRow, lineId: string) {
    const l = await ctx().trx.selectFrom('contract_line').selectAll().where('id', '=', lineId).where('contract_id', '=', contract.id).executeTakeFirst();
    if (!l) throw new NotFoundError('Contract line', lineId);
    return l;
  }

  /** Checks one change without writing; apply calls it again inside the approving transaction. */
  private async check(contract: ContractRow, change: Amendment): Promise<void> {
    switch (change.op) {
      case 'add_line':
        checkWithinContract(contract, change.startDate, change.endDate);
        await this.afterInvoiced(contract, change.startDate, 'A new line');
        return;
      case 'end_line': {
        const l = await this.line(contract, change.lineId);
        if (change.endDate < l.start_date) throw new ValidationError(`The line starts on ${l.start_date}; it cannot end before that`, undefined, 'dates_reversed');
        if (l.billed_through && change.endDate < l.billed_through) {
          throw new ValidationError(`The line is invoiced through ${l.billed_through}; end it on or after that, or issue a credit note`, undefined, 'already_invoiced');
        }
        return;
      }
      case 'change_quantity': {
        const l = await this.line(contract, change.lineId);
        if (change.from <= l.start_date || (l.end_date !== null && change.from > l.end_date)) {
          throw new ValidationError(`The change date must fall inside the line (${l.start_date} to ${l.end_date ?? 'open'}) and after its first day`, undefined, 'outside_line');
        }
        if (change.quantity === l.quantity) throw new ValidationError('The quantity is unchanged', undefined, 'no_change');
        await this.afterInvoiced(contract, change.from, 'A quantity change');
        return;
      }
      case 'add_charge':
        checkWithinContract(contract, change.chargeDate, change.chargeDate);
        return;
      case 'cancel_charge': {
        const c = await ctx().trx.selectFrom('one_time_charge').select(['invoiced_at']).where('id', '=', change.chargeId).where('contract_id', '=', contract.id).executeTakeFirst();
        if (!c) throw new NotFoundError('One-time charge', change.chargeId);
        if (c.invoiced_at) throw new ValidationError('The charge is already invoiced; issue a credit note instead', undefined, 'already_invoiced');
        return;
      }
      case 'add_discount':
        if (change.validTo !== null && change.validTo < change.validFrom) throw new ValidationError('The discount ends before it starts', undefined, 'dates_reversed');
        await this.afterInvoiced(contract, change.validFrom, 'A new discount');
        return;
      case 'end_discount': {
        const d = await ctx().trx.selectFrom('contract_discount').select(['valid_from']).where('id', '=', change.discountId).where('contract_id', '=', contract.id).executeTakeFirst();
        if (!d) throw new NotFoundError('Discount', change.discountId);
        if (change.validTo < d.valid_from) throw new ValidationError(`The discount starts on ${d.valid_from}; it cannot end before that`, undefined, 'dates_reversed');
        await this.afterInvoiced(contract, change.validTo, 'Ending a discount');
        return;
      }
      case 'add_usage':
        checkWithinContract(contract, change.startDate, change.endDate);
        await this.afterUsageBilled(contract, change.itemId, change.startDate, 'A new usage line');
        return;
      case 'end_usage': {
        const u = await ctx().trx.selectFrom('contract_usage_line').select(['start_date', 'billed_through']).where('id', '=', change.usageLineId).where('contract_id', '=', contract.id).executeTakeFirst();
        if (!u) throw new NotFoundError('Usage line', change.usageLineId);
        if (change.endDate < u.start_date) throw new ValidationError(`The usage line starts on ${u.start_date}; it cannot end before that`, undefined, 'dates_reversed');
        if (u.billed_through && change.endDate < u.billed_through) throw new ValidationError(`Usage is invoiced through ${u.billed_through}; end the line on or after that`, undefined, 'already_invoiced');
        return;
      }
      case 'end_contract':
        if (change.endDate < contract.start_date) throw new ValidationError(`The contract starts on ${contract.start_date}`, undefined, 'dates_reversed');
        if (contract.end_date && change.endDate > contract.end_date) throw new ValidationError(`The contract already ends on ${contract.end_date}`, undefined, 'no_change');
        {
          const billed = await this.billedThrough(contract.id);
          if (billed && change.endDate < billed) throw new ValidationError(`The contract is invoiced through ${billed}; end it on or after that, or issue a credit note`, undefined, 'already_invoiced');
        }
        return;
    }
  }

  private async applyChange(contract: ContractRow, change: Amendment): Promise<void> {
    await this.check(contract, change);
    const { trx } = ctx();
    switch (change.op) {
      case 'add_line': {
        const { op: _op, ...line } = change;
        await this.contracts.insertLine(contract, line, null);
        return;
      }
      case 'end_line':
        await trx.updateTable('contract_line').set({ end_date: change.endDate }).where('id', '=', change.lineId).execute();
        return;
      case 'change_quantity': {
        // Lines are never edited: end the old one the day before and continue with a new line.
        const old = await this.line(contract, change.lineId);
        await trx.updateTable('contract_line').set({ end_date: dayBefore(change.from) }).where('id', '=', old.id).execute();
        await this.contracts.insertLine(
          contract,
          { itemId: old.item_id, quantity: change.quantity, unitPrice: old.unit_price, discountPercent: old.discount_percent, startDate: change.from, endDate: old.end_date, note: old.note },
          old.id,
        );
        return;
      }
      case 'add_charge': {
        const { op: _op, ...charge } = change;
        await this.contracts.insertCharge(contract, charge);
        return;
      }
      case 'cancel_charge':
        await trx.deleteFrom('one_time_charge').where('id', '=', change.chargeId).execute();
        return;
      case 'add_discount': {
        const { op: _op, ...discount } = change;
        await this.contracts.insertDiscount(contract, discount);
        return;
      }
      case 'add_usage': {
        const { op: _op, ...usage } = change;
        await this.contracts.insertUsageLine(contract, usage);
        return;
      }
      case 'end_usage':
        await trx.updateTable('contract_usage_line').set({ end_date: change.endDate }).where('id', '=', change.usageLineId).execute();
        return;
      case 'end_discount':
        await trx.updateTable('contract_discount').set({ valid_to: change.validTo }).where('id', '=', change.discountId).execute();
        return;
      case 'end_contract':
        await trx.updateTable('contract').set({ end_date: change.endDate }).where('id', '=', contract.id).execute();
        // Lines and discounts that would only start after the new end were never invoiced: drop them.
        await trx.deleteFrom('contract_line').where('contract_id', '=', contract.id).where('start_date', '>', change.endDate).where('billed_through', 'is', null).execute();
        await trx.deleteFrom('contract_discount').where('contract_id', '=', contract.id).where('valid_from', '>', change.endDate).execute();
        await trx
          .updateTable('contract_line')
          .set({ end_date: change.endDate })
          .where('contract_id', '=', contract.id)
          .where((eb) => eb.or([eb('end_date', 'is', null), eb('end_date', '>', change.endDate)]))
          .execute();
        await trx
          .updateTable('contract_discount')
          .set({ valid_to: change.endDate })
          .where('contract_id', '=', contract.id)
          .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>', change.endDate)]))
          .execute();
        // Keep our in-memory copy in step, in case later changes in this request check the end date.
        contract.end_date = change.endDate;
        return;
    }
  }
}
