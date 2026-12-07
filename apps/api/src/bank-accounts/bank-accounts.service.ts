import { Injectable, type OnModuleInit } from '@nestjs/common';
import { isValidIban, normalizeIban } from '@erp/domain';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import { SELLER_BANKS, ibanMatchesBank, type SellerBank } from './seller-banks.js';

export const SELLER_ACCOUNT_ADD = 'bank.seller_account.add';
export const SELLER_ACCOUNT_DEACTIVATE = 'bank.seller_account.deactivate';
const APPROVERS = ['finance_approver', 'org_owner'];

type AddPayload = { legalEntityId: string; bank: SellerBank; iban: string; currency: string; label: string };
type DeactivatePayload = { accountId: string };

export interface SellerBankAccountView {
  id: string;
  bank: SellerBank;
  bankName: string;
  iban: string;
  bic: string;
  currency: string;
  label: string;
  status: string;
  customersAssigned: number;
}

/** Our receiving bank accounts (PBZ, Erste). Every change needs a second person (gap review C5). */
@Injectable()
export class BankAccountsService implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<AddPayload>(SELLER_ACCOUNT_ADD, {
      approverRoles: APPROVERS,
      validate: (p) => this.checkNewAccount(p),
      apply: async (p, req) => {
        await this.checkNewAccount(p);
        const c = ctx();
        const row = await c.trx
          .insertInto('seller_bank_account')
          .values({ tenant_id: c.tenantId, legal_entity_id: p.legalEntityId, bank: p.bank, iban: p.iban, bic: SELLER_BANKS[p.bank].bic, currency: p.currency, label: p.label, approval_id: req.id })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.audit.record({ action: 'bank.seller_account.added', entityType: 'seller_bank_account', entityId: row.id, after: p, metadata: { approvalId: req.id, notifyFinance: true } });
      },
    });
    this.approvals.register<DeactivatePayload>(SELLER_ACCOUNT_DEACTIVATE, {
      approverRoles: APPROVERS,
      apply: async (p, req) => {
        const inUse = await this.customersUsing(p.accountId);
        if (inUse > 0) throw new ConflictError(`${inUse} customer(s) still pay into this account; assign them another account first`, 'account_in_use');
        await ctx().trx.updateTable('seller_bank_account').set({ status: 'inactive' }).where('id', '=', p.accountId).execute();
        await this.audit.record({ action: 'bank.seller_account.deactivated', entityType: 'seller_bank_account', entityId: p.accountId, metadata: { approvalId: req.id, notifyFinance: true } });
      },
    });
  }

  async list(): Promise<SellerBankAccountView[]> {
    const { trx } = ctx();
    const rows = await trx
      .selectFrom('seller_bank_account as a')
      .leftJoin('customer as c', 'c.receiving_bank_account_id', 'a.id')
      .select(['a.id', 'a.bank', 'a.iban', 'a.bic', 'a.currency', 'a.label', 'a.status'])
      .select((eb) => eb.fn.count<string>('c.id').as('customers'))
      .groupBy('a.id')
      .orderBy('a.bank')
      .execute();
    return rows.map((r) => ({ id: r.id, bank: r.bank, bankName: SELLER_BANKS[r.bank].name, iban: r.iban, bic: r.bic, currency: r.currency, label: r.label, status: r.status, customersAssigned: Number(r.customers) }));
  }

  async requestAdd(input: { bank: SellerBank; iban: string; currency: string; label: string; reason: string }): Promise<ApprovalRequestView> {
    const le = await ctx().trx.selectFrom('legal_entity').select('id').executeTakeFirst();
    if (!le) throw new NotFoundError('Legal entity');
    const payload: AddPayload = { legalEntityId: le.id, bank: input.bank, iban: normalizeIban(input.iban), currency: input.currency, label: input.label };
    return this.approvals.request({ kind: SELLER_ACCOUNT_ADD, entityType: 'seller_bank_account', entityId: payload.iban, payload, reason: input.reason });
  }

  async requestDeactivate(accountId: string, reason: string): Promise<ApprovalRequestView> {
    const acc = await this.get(accountId);
    if (acc.status !== 'active') throw new ConflictError('The account is already inactive');
    return this.approvals.request({ kind: SELLER_ACCOUNT_DEACTIVATE, entityType: 'seller_bank_account', entityId: accountId, payload: { accountId }, currentValue: { iban: acc.iban, status: acc.status }, reason });
  }

  async get(id: string) {
    const acc = await ctx().trx.selectFrom('seller_bank_account').selectAll().where('id', '=', id).executeTakeFirst();
    if (!acc) throw new NotFoundError('Bank account', id);
    return acc;
  }

  private async customersUsing(accountId: string): Promise<number> {
    const r = await ctx().trx.selectFrom('customer').select((eb) => eb.fn.countAll<string>().as('n')).where('receiving_bank_account_id', '=', accountId).executeTakeFirstOrThrow();
    return Number(r.n);
  }

  private async checkNewAccount(p: AddPayload): Promise<void> {
    if (!(p.bank in SELLER_BANKS)) throw new ValidationError('Receiving accounts may only be at PBZ or Erste');
    if (!isValidIban(p.iban)) throw new ValidationError('The IBAN is not valid (checksum or length)', [{ field: 'iban', message: 'Invalid IBAN' }]);
    if (!ibanMatchesBank(p.iban, p.bank)) throw new ValidationError(`The IBAN does not belong to ${SELLER_BANKS[p.bank].name}`, [{ field: 'iban', message: 'Bank code does not match the bank' }]);
    const exists = await ctx().trx.selectFrom('seller_bank_account').select('id').where('iban', '=', p.iban).executeTakeFirst();
    if (exists) throw new ConflictError('This account is already registered', 'duplicate_iban');
  }
}
