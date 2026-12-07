import { Injectable, type OnModuleInit } from '@nestjs/common';
import { isValidIban, isValidOib, normalizeIban } from '@erp/domain';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx, userId } from '../infra/db/context.js';

export const SUPPLIER_BANK_ACCOUNT = 'supplier.bank_account';
/** Bank details decide where money goes: finance approves (gap review C5). */
const BANK_APPROVERS = ['finance_approver', 'org_owner'];

export interface SupplierInput {
  name: string;
  country: string;
  oib: string | null;
  vatId: string | null;
  taxId: string | null;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  emailDomains: string[];
  paymentTermsDays: number;
  defaultCostCenter: string | null;
}

export interface SupplierView extends SupplierInput {
  id: string;
  status: string;
  bankAccounts: { id: string; iban: string; verification: string; validFrom: Date; endedAt: Date | null; endedReason: string | null }[];
  pendingBankChange: { id: string; iban: string; requestedAt: Date } | null;
}

type BankPayload = { supplierId: string; iban: string; verification: string; replaceExisting: boolean };

/**
 * Supplier master data. Everything but bank details is edited directly; a new IBAN needs a second
 * person and a note on how it was verified (call-back to a known contact), because a changed IBAN
 * is the classic invoice fraud (gap review C5).
 */
@Injectable()
export class SuppliersService implements OnModuleInit {
  /** Set by SupplierInvoicesService: open invoices of the supplier are checked again after a bank change. */
  onBankDetailsChanged: (supplierId: string) => Promise<void> = async () => {};

  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<BankPayload>(SUPPLIER_BANK_ACCOUNT, {
      approverRoles: BANK_APPROVERS,
      validate: async (p) => {
        await this.row(p.supplierId);
      },
      apply: async (p, req) => {
        const c = ctx();
        if (p.replaceExisting) {
          await c.trx.updateTable('supplier_bank_account').set({ ended_at: new Date(), ended_reason: `Replaced by ${p.iban} (approval ${req.id})` }).where('supplier_id', '=', p.supplierId).where('ended_at', 'is', null).execute();
        }
        await c.trx.insertInto('supplier_bank_account').values({ tenant_id: c.tenantId, supplier_id: p.supplierId, iban: p.iban, verification: p.verification, approval_id: req.id }).execute();
        await this.audit.record({ action: 'supplier.bank_account_added', entityType: 'supplier', entityId: p.supplierId, before: req.currentValue, after: { iban: p.iban, verification: p.verification, replaceExisting: p.replaceExisting }, metadata: { approvalId: req.id } });
        await this.onBankDetailsChanged(p.supplierId);
      },
    });
  }

  async list(): Promise<SupplierView[]> {
    const ids = (await ctx().trx.selectFrom('supplier').select('id').orderBy('name').execute()).map((r) => r.id);
    return Promise.all(ids.map((id) => this.get(id)));
  }

  async get(id: string): Promise<SupplierView> {
    const { trx } = ctx();
    const s = await this.row(id);
    const accounts = await trx.selectFrom('supplier_bank_account').selectAll().where('supplier_id', '=', id).orderBy('valid_from', 'desc').execute();
    const pending = await trx.selectFrom('approval_request').select(['id', 'payload', 'requested_at']).where('kind', '=', SUPPLIER_BANK_ACCOUNT).where('entity_id', '=', id).where('status', '=', 'pending').executeTakeFirst();
    return {
      id: s.id,
      name: s.name,
      country: s.country,
      oib: s.oib,
      vatId: s.vat_id,
      taxId: s.tax_id,
      street: s.street,
      postalCode: s.postal_code,
      city: s.city,
      emailDomains: s.email_domains,
      paymentTermsDays: s.payment_terms_days,
      defaultCostCenter: s.default_cost_center,
      status: s.status,
      bankAccounts: accounts.map((a) => ({ id: a.id, iban: a.iban, verification: a.verification, validFrom: a.valid_from, endedAt: a.ended_at, endedReason: a.ended_reason })),
      pendingBankChange: pending ? { id: pending.id, iban: String((pending.payload as BankPayload).iban), requestedAt: pending.requested_at } : null,
    };
  }

  async create(input: SupplierInput): Promise<SupplierView> {
    this.check(input);
    const c = ctx();
    await this.assertUnique(input, null);
    const row = await c.trx.insertInto('supplier').values({ tenant_id: c.tenantId, ...columns(input), created_by: userId() }).returning('id').executeTakeFirstOrThrow();
    await this.audit.record({ action: 'supplier.created', entityType: 'supplier', entityId: row.id, after: input });
    return this.get(row.id);
  }

  async update(id: string, input: SupplierInput & { status: 'active' | 'blocked' }): Promise<SupplierView> {
    this.check(input);
    const before = await this.get(id);
    await this.assertUnique(input, id);
    await ctx().trx.updateTable('supplier').set({ ...columns(input), status: input.status }).where('id', '=', id).execute();
    await this.audit.record({ action: 'supplier.updated', entityType: 'supplier', entityId: id, before: { ...before, bankAccounts: undefined }, after: input });
    return this.get(id);
  }

  /** Asks a second person to approve new bank details. */
  async requestBankAccount(supplierId: string, input: { iban: string; verification: string; replaceExisting: boolean; reason: string }): Promise<ApprovalRequestView> {
    const s = await this.get(supplierId);
    if (!isValidIban(input.iban)) throw new ValidationError(`${input.iban} is not a valid IBAN`, undefined, 'invalid_iban');
    const iban = normalizeIban(input.iban);
    if (s.bankAccounts.some((a) => !a.endedAt && a.iban === iban)) throw new ConflictError('This IBAN is already approved for the supplier', 'iban_exists');
    return this.approvals.request({
      kind: SUPPLIER_BANK_ACCOUNT,
      entityType: 'supplier',
      entityId: supplierId,
      payload: { supplierId, iban, verification: input.verification, replaceExisting: input.replaceExisting },
      currentValue: { ibans: s.bankAccounts.filter((a) => !a.endedAt).map((a) => a.iban) },
      reason: input.reason,
    });
  }

  /** Ending bank details only narrows where money can go, so it needs no second person; it is audited. */
  async endBankAccount(supplierId: string, accountId: string, reason: string): Promise<SupplierView> {
    const res = await ctx().trx.updateTable('supplier_bank_account').set({ ended_at: new Date(), ended_reason: reason }).where('id', '=', accountId).where('supplier_id', '=', supplierId).where('ended_at', 'is', null).executeTakeFirst();
    if (Number(res.numUpdatedRows) === 0) throw new NotFoundError('Active bank account', accountId);
    await this.audit.record({ action: 'supplier.bank_account_ended', entityType: 'supplier', entityId: supplierId, metadata: { accountId, reason } });
    await this.onBankDetailsChanged(supplierId);
    return this.get(supplierId);
  }

  async approvedIbans(supplierId: string): Promise<string[]> {
    const rows = await ctx().trx.selectFrom('supplier_bank_account').select('iban').where('supplier_id', '=', supplierId).where('ended_at', 'is', null).execute();
    return rows.map((r) => r.iban);
  }

  /** The supplier a received e-invoice comes from, by OIB or VAT ID. */
  async findByTaxId(oib: string | null, vatId: string | null): Promise<{ id: string; default_cost_center: string | null } | undefined> {
    if (!oib && !vatId) return undefined;
    return ctx()
      .trx.selectFrom('supplier')
      .select(['id', 'default_cost_center'])
      .where((eb) => eb.or([...(oib ? [eb('oib', '=', oib)] : []), ...(vatId ? [eb('vat_id', '=', vatId)] : [])]))
      .executeTakeFirst();
  }

  async row(id: string) {
    const s = await ctx().trx.selectFrom('supplier').selectAll().where('id', '=', id).executeTakeFirst();
    if (!s) throw new NotFoundError('Supplier', id);
    return s;
  }

  private check(input: SupplierInput): void {
    if (input.country === 'HR' && !input.oib) throw new ValidationError('A Croatian supplier needs an OIB', undefined, 'oib_required');
    if (input.oib && !isValidOib(input.oib)) throw new ValidationError(`OIB ${input.oib} fails its check digit`, undefined, 'invalid_oib');
  }

  private async assertUnique(input: SupplierInput, exceptId: string | null): Promise<void> {
    const dup = await this.findByTaxId(input.oib, input.vatId);
    if (dup && dup.id !== exceptId) throw new ConflictError('A supplier with this OIB or VAT ID already exists', 'duplicate_supplier');
  }
}

function columns(i: SupplierInput) {
  return {
    name: i.name,
    country: i.country,
    oib: i.oib,
    vat_id: i.vatId,
    tax_id: i.taxId,
    street: i.street,
    postal_code: i.postalCode,
    city: i.city,
    email_domains: i.emailDomains.map((d) => d.toLowerCase()),
    payment_terms_days: i.paymentTermsDays,
    default_cost_center: i.defaultCostCenter,
  };
}
