import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import { CustomersService } from './customers.service.js';

export const CUSTOMER_BANK_ACCOUNT = 'customer.bank_account';
export const CUSTOMER_SPLIT_PROFILE = 'customer.split_profile';

type BankPayload = { customerId: string; bankAccountId: string };
type SplitPayload = { customerId: string; splitProfile: 'combined' | 'wht_split'; effectiveFrom: string };

/**
 * Customer changes that need a second person:
 *  - which of our accounts the customer pays into (gap review C5: bank-detail fraud);
 *  - one combined invoice or the WHT split (spec §4.4: effective-dated, with approver).
 */
@Injectable()
export class CustomerChangeRequests implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<BankPayload>(CUSTOMER_BANK_ACCOUNT, {
      approverRoles: ['finance_approver', 'org_owner'],
      validate: (p) => this.checkBankAccount(p),
      apply: async (p, req) => {
        await this.checkBankAccount(p);
        await ctx().trx.updateTable('customer').set({ receiving_bank_account_id: p.bankAccountId }).where('id', '=', p.customerId).execute();
        await this.audit.record({ action: 'customer.bank_account_assigned', entityType: 'customer', entityId: p.customerId, before: req.currentValue, after: p, metadata: { approvalId: req.id, notifyFinance: true } });
      },
    });
    this.approvals.register<SplitPayload>(CUSTOMER_SPLIT_PROFILE, {
      approverRoles: ['finance_approver', 'tax_manager', 'org_owner'],
      apply: async (p, req) => {
        await ctx().trx.updateTable('customer').set({ split_profile: p.splitProfile, split_profile_from: p.effectiveFrom }).where('id', '=', p.customerId).execute();
        await this.audit.record({ action: 'customer.split_profile_changed', entityType: 'customer', entityId: p.customerId, before: req.currentValue, after: p, metadata: { approvalId: req.id } });
      },
    });
  }

  async requestBankAccount(customerId: string, bankAccountId: string, reason: string): Promise<ApprovalRequestView> {
    const customer = await this.customers.row(customerId);
    if (customer.receiving_bank_account_id === bankAccountId) throw new ConflictError('This account is already assigned');
    const current = customer.receiving_bank_account_id
      ? await ctx().trx.selectFrom('seller_bank_account').select(['id', 'bank', 'iban']).where('id', '=', customer.receiving_bank_account_id).executeTakeFirst()
      : null;
    const next = await ctx().trx.selectFrom('seller_bank_account').select(['bank', 'iban']).where('id', '=', bankAccountId).executeTakeFirst();
    return this.approvals.request({
      kind: CUSTOMER_BANK_ACCOUNT,
      entityType: 'customer',
      entityId: customerId,
      // Old and new IBAN side by side, so the approver sees exactly what changes (gap review C5).
      payload: { customerId, bankAccountId, bank: next?.bank ?? null, iban: next?.iban ?? null },
      currentValue: current ? { bankAccountId: current.id, bank: current.bank, iban: current.iban } : null,
      reason,
    });
  }

  async requestSplitProfile(customerId: string, splitProfile: SplitPayload['splitProfile'], effectiveFrom: string, reason: string): Promise<ApprovalRequestView> {
    const customer = await this.customers.row(customerId);
    if (customer.split_profile === splitProfile) throw new ConflictError(`The customer already uses ${splitProfile}`);
    return this.approvals.request({
      kind: CUSTOMER_SPLIT_PROFILE,
      entityType: 'customer',
      entityId: customerId,
      payload: { customerId, splitProfile, effectiveFrom },
      currentValue: { splitProfile: customer.split_profile, effectiveFrom: customer.split_profile_from },
      reason,
    });
  }

  private async checkBankAccount(p: BankPayload): Promise<void> {
    const customer = await this.customers.row(p.customerId);
    const account = await ctx().trx.selectFrom('seller_bank_account').selectAll().where('id', '=', p.bankAccountId).executeTakeFirst();
    if (!account) throw new NotFoundError('Bank account', p.bankAccountId);
    if (account.status !== 'active') throw new ValidationError('The bank account is not active');
    if (account.currency !== customer.currency) throw new ValidationError(`The account is in ${account.currency} but the customer is invoiced in ${customer.currency}`);
  }
}
