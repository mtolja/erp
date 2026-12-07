import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import type { ContractDiscountTable, ContractLineTable, ContractTable, ContractUsageLineTable, OneTimeChargeTable } from '../infra/db/schema.js';
import type { Selectable } from 'kysely';
import type { ChargeInput, CreateContractInput, DiscountInput, LineInput, UpdateDraftInput, UsageLineInput } from './contracts.schemas.js';

export type ContractRow = Selectable<ContractTable>;
type LineRow = Selectable<ContractLineTable>;
type ChargeRow = Selectable<OneTimeChargeTable>;
type DiscountRow = Selectable<ContractDiscountTable>;
type UsageLineRow = Selectable<ContractUsageLineTable>;

export interface ContractView {
  id: string;
  number: string;
  title: string;
  customerId: string;
  customerName: string;
  billingAccountId: string;
  billingAccountCode: string;
  currency: string;
  startDate: string;
  endDate: string | null;
  billingFrequency: string;
  proration: string;
  poNumber: string | null;
  poValidTo: string | null;
  status: string;
}

export interface ContractDetail extends ContractView {
  lines: { id: string; itemId: string; itemCode: string; itemName: string; quantity: string; unitPrice: string | null; discountPercent: string | null; startDate: string; endDate: string | null; note: string; billedThrough: string | null; replacesLineId: string | null }[];
  charges: { id: string; itemId: string; itemCode: string; itemName: string; quantity: string; unitPrice: string | null; discountPercent: string | null; chargeDate: string; note: string; invoicedAt: Date | null }[];
  usageLines: { id: string; itemId: string; itemCode: string; itemName: string; includedQuantity: string; unitPrice: string | null; discountPercent: string | null; minimumCharge: string | null; startDate: string; endDate: string | null; note: string; billedThrough: string | null }[];
  discounts: { id: string; kind: string; value: string; appliesTo: string; validFrom: string; validTo: string | null; label: string }[];
  pendingApprovals: { id: string; kind: string; payload: Record<string, unknown>; requestedAt: Date }[];
}

/**
 * Contracts and the edits that need no second person: anything on a draft, and the PO reference.
 * Activation and every change to an active contract go through ContractChangeRequests.
 */
@Injectable()
export class ContractsService {
  constructor(private readonly audit: AuditService) {}

  async list(filter: { customerId?: string }): Promise<ContractView[]> {
    let q = this.baseQuery().orderBy('contract.start_date', 'desc');
    if (filter.customerId) q = q.where('contract.customer_id', '=', filter.customerId);
    return (await q.limit(1000).execute()).map(toView);
  }

  async get(id: string): Promise<ContractDetail> {
    const { trx } = ctx();
    const header = await this.baseQuery().where('contract.id', '=', id).executeTakeFirst();
    if (!header) throw new NotFoundError('Contract', id);
    const [lines, charges, discounts, pending, usage] = await Promise.all([
      trx.selectFrom('contract_line').selectAll().where('contract_id', '=', id).orderBy('start_date').orderBy('created_at').execute(),
      trx.selectFrom('one_time_charge').selectAll().where('contract_id', '=', id).orderBy('charge_date').execute(),
      trx.selectFrom('contract_discount').selectAll().where('contract_id', '=', id).orderBy('valid_from').execute(),
      trx.selectFrom('approval_request').select(['id', 'kind', 'payload', 'requested_at']).where('status', '=', 'pending').where('entity_type', '=', 'contract').where('entity_id', '=', id).execute(),
      this.usageLines(id),
    ]);
    const items = await this.itemNames([...lines.map((l) => l.item_id), ...charges.map((c) => c.item_id), ...usage.map((u) => u.item_id)]);
    const item = (itemId: string) => items.get(itemId) ?? { code: '?', name: '?' };
    return {
      ...toView(header),
      lines: lines.map((l) => ({ id: l.id, itemId: l.item_id, itemCode: item(l.item_id).code, itemName: item(l.item_id).name, quantity: l.quantity, unitPrice: l.unit_price, discountPercent: l.discount_percent, startDate: l.start_date, endDate: l.end_date, note: l.note, billedThrough: l.billed_through, replacesLineId: l.replaces_line_id })),
      charges: charges.map((c) => ({ id: c.id, itemId: c.item_id, itemCode: item(c.item_id).code, itemName: item(c.item_id).name, quantity: c.quantity, unitPrice: c.unit_price, discountPercent: c.discount_percent, chargeDate: c.charge_date, note: c.note, invoicedAt: c.invoiced_at })),
      usageLines: usage.map((u) => ({ id: u.id, itemId: u.item_id, itemCode: item(u.item_id).code, itemName: item(u.item_id).name, includedQuantity: u.included_quantity, unitPrice: u.unit_price, discountPercent: u.discount_percent, minimumCharge: u.minimum_charge, startDate: u.start_date, endDate: u.end_date, note: u.note, billedThrough: u.billed_through })),
      discounts: discounts.map(discountView),
      pendingApprovals: pending.map((p) => ({ id: p.id, kind: p.kind, payload: p.payload as Record<string, unknown>, requestedAt: p.requested_at })),
    };
  }

  async create(input: CreateContractInput): Promise<ContractDetail> {
    const c = ctx();
    const account = await c.trx.selectFrom('billing_account').select(['customer_id', 'status']).where('id', '=', input.billingAccountId).executeTakeFirst();
    if (!account || account.customer_id !== input.customerId) throw new ValidationError('The billing account does not belong to this customer', undefined, 'billing_account_mismatch');
    if (account.status !== 'active') throw new ValidationError('The billing account is closed', undefined, 'billing_account_closed');
    checkDates(input.startDate, input.endDate);
    await this.assertNumberFree(input.number);
    const row = await c.trx
      .insertInto('contract')
      .values({
        tenant_id: c.tenantId,
        customer_id: input.customerId,
        billing_account_id: input.billingAccountId,
        number: input.number,
        title: input.title,
        currency: input.currency,
        start_date: input.startDate,
        end_date: input.endDate,
        billing_frequency: input.billingFrequency,
        proration: input.proration,
        po_number: input.poNumber,
        po_valid_to: input.poValidTo,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'contract.created', entityType: 'contract', entityId: row.id, after: input });
    return this.get(row.id);
  }

  async updateDraft(id: string, input: UpdateDraftInput): Promise<ContractDetail> {
    const before = await this.draft(id);
    if (input.billingAccountId && input.billingAccountId !== before.billing_account_id) {
      const account = await ctx().trx.selectFrom('billing_account').select('customer_id').where('id', '=', input.billingAccountId).executeTakeFirst();
      if (account?.customer_id !== before.customer_id) throw new ValidationError('The billing account does not belong to this customer', undefined, 'billing_account_mismatch');
    }
    if (input.number && input.number !== before.number) await this.assertNumberFree(input.number);
    checkDates(input.startDate ?? before.start_date, input.endDate === undefined ? before.end_date : input.endDate);
    await ctx()
      .trx.updateTable('contract')
      .set({
        billing_account_id: input.billingAccountId,
        number: input.number,
        title: input.title,
        start_date: input.startDate,
        end_date: input.endDate,
        billing_frequency: input.billingFrequency,
        proration: input.proration,
        po_number: input.poNumber,
        po_valid_to: input.poValidTo,
      })
      .where('id', '=', id)
      .execute();
    await this.audit.record({ action: 'contract.updated', entityType: 'contract', entityId: id, before: pick(before, input), after: input });
    return this.get(id);
  }

  /** The PO reference only prints in the invoice header, so it may change on an active contract without approval (audited). */
  async setPo(id: string, poNumber: string | null, poValidTo: string | null): Promise<ContractDetail> {
    const before = await this.row(id);
    await ctx().trx.updateTable('contract').set({ po_number: poNumber, po_valid_to: poValidTo }).where('id', '=', id).execute();
    await this.audit.record({ action: 'contract.po_changed', entityType: 'contract', entityId: id, before: { poNumber: before.po_number, poValidTo: before.po_valid_to }, after: { poNumber, poValidTo } });
    return this.get(id);
  }

  async addLineToDraft(id: string, input: LineInput): Promise<ContractDetail> {
    const contract = await this.draft(id);
    await this.insertLine(contract, input, null);
    return this.get(id);
  }

  async addChargeToDraft(id: string, input: ChargeInput): Promise<ContractDetail> {
    const contract = await this.draft(id);
    await this.insertCharge(contract, input);
    return this.get(id);
  }

  async addUsageToDraft(id: string, input: UsageLineInput): Promise<ContractDetail> {
    const contract = await this.draft(id);
    await this.insertUsageLine(contract, input);
    return this.get(id);
  }

  async addDiscountToDraft(id: string, input: DiscountInput): Promise<ContractDetail> {
    const contract = await this.draft(id);
    await this.insertDiscount(contract, input);
    return this.get(id);
  }

  async removeFromDraft(id: string, table: 'contract_line' | 'one_time_charge' | 'contract_discount' | 'contract_usage_line', childId: string): Promise<ContractDetail> {
    await this.draft(id);
    const deleted = await ctx().trx.deleteFrom(table).where('id', '=', childId).where('contract_id', '=', id).returningAll().executeTakeFirst();
    if (!deleted) throw new NotFoundError('Contract entry', childId);
    await this.audit.record({ action: `contract.${table}_removed`, entityType: 'contract', entityId: id, before: deleted });
    return this.get(id);
  }

  // ---- Used by ContractChangeRequests and the invoice run ----

  async row(id: string): Promise<ContractRow> {
    const r = await ctx().trx.selectFrom('contract').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) throw new NotFoundError('Contract', id);
    return r;
  }

  async insertLine(contract: ContractRow, input: LineInput, replacesLineId: string | null): Promise<string> {
    await this.checkItem(input.itemId, 'recurring');
    checkWithinContract(contract, input.startDate, input.endDate);
    const c = ctx();
    const row = await c.trx
      .insertInto('contract_line')
      .values({ tenant_id: c.tenantId, contract_id: contract.id, item_id: input.itemId, quantity: input.quantity, unit_price: input.unitPrice, discount_percent: input.discountPercent, start_date: input.startDate, end_date: input.endDate, note: input.note, replaces_line_id: replacesLineId })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'contract.line_added', entityType: 'contract', entityId: contract.id, after: { lineId: row.id, ...input, replacesLineId } });
    return row.id;
  }

  async insertCharge(contract: ContractRow, input: ChargeInput): Promise<string> {
    await this.checkItem(input.itemId, 'one_time');
    checkWithinContract(contract, input.chargeDate, input.chargeDate);
    const c = ctx();
    const row = await c.trx
      .insertInto('one_time_charge')
      .values({ tenant_id: c.tenantId, contract_id: contract.id, item_id: input.itemId, quantity: input.quantity, unit_price: input.unitPrice, discount_percent: input.discountPercent, charge_date: input.chargeDate, note: input.note })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'contract.charge_added', entityType: 'contract', entityId: contract.id, after: { chargeId: row.id, ...input } });
    return row.id;
  }

  async insertUsageLine(contract: ContractRow, input: UsageLineInput): Promise<string> {
    await this.checkItem(input.itemId, 'usage');
    checkWithinContract(contract, input.startDate, input.endDate);
    const c = ctx();
    // One usage line per item at a time: two would bill the same records twice.
    const clash = await c.trx
      .selectFrom('contract_usage_line')
      .select('id')
      .where('contract_id', '=', contract.id)
      .where('item_id', '=', input.itemId)
      .where((eb) => eb.or([eb('end_date', 'is', null), eb('end_date', '>=', input.startDate)]))
      .$if(input.endDate !== null, (q) => q.where('start_date', '<=', input.endDate!))
      .executeTakeFirst();
    if (clash) throw new ConflictError('The contract already bills this usage item in that period; end the existing usage line first', 'usage_line_overlap');
    const row = await c.trx
      .insertInto('contract_usage_line')
      .values({ tenant_id: c.tenantId, contract_id: contract.id, item_id: input.itemId, included_quantity: input.includedQuantity, unit_price: input.unitPrice, discount_percent: input.discountPercent, minimum_charge: input.minimumCharge, start_date: input.startDate, end_date: input.endDate, note: input.note })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'contract.usage_line_added', entityType: 'contract', entityId: contract.id, after: { usageLineId: row.id, ...input } });
    return row.id;
  }

  async insertDiscount(contract: ContractRow, input: DiscountInput): Promise<string> {
    if (input.kind === 'percent' && Number(input.value) > 100) throw new ValidationError('A percentage discount cannot exceed 100', undefined, 'discount_too_large');
    checkDates(input.validFrom, input.validTo);
    const c = ctx();
    const row = await c.trx
      .insertInto('contract_discount')
      .values({ tenant_id: c.tenantId, contract_id: contract.id, kind: input.kind, value: input.value, applies_to: input.appliesTo, valid_from: input.validFrom, valid_to: input.validTo, label: input.label })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'contract.discount_added', entityType: 'contract', entityId: contract.id, after: { discountId: row.id, ...input } });
    return row.id;
  }

  async lines(contractId: string): Promise<LineRow[]> {
    return ctx().trx.selectFrom('contract_line').selectAll().where('contract_id', '=', contractId).execute();
  }

  async charges(contractId: string): Promise<ChargeRow[]> {
    return ctx().trx.selectFrom('one_time_charge').selectAll().where('contract_id', '=', contractId).execute();
  }

  async usageLines(contractId: string): Promise<UsageLineRow[]> {
    return ctx().trx.selectFrom('contract_usage_line').selectAll().where('contract_id', '=', contractId).orderBy('start_date').execute();
  }

  async discounts(contractId: string): Promise<DiscountRow[]> {
    return ctx().trx.selectFrom('contract_discount').selectAll().where('contract_id', '=', contractId).execute();
  }

  // ---- helpers ----

  private async draft(id: string): Promise<ContractRow> {
    const r = await this.row(id);
    if (r.status !== 'draft') throw new ConflictError('The contract is active: request an amendment instead of editing it', 'contract_not_draft');
    return r;
  }

  private async assertNumberFree(number: string): Promise<void> {
    const taken = await ctx().trx.selectFrom('contract').select('id').where('number', '=', number).executeTakeFirst();
    if (taken) throw new ConflictError(`Contract number ${number} is already used`, 'duplicate_contract_number');
  }

  /** Each kind of contract entry needs an item of the same charge type (recurring, one-time or usage). */
  private async checkItem(itemId: string, chargeType: 'recurring' | 'one_time' | 'usage'): Promise<void> {
    const item = await ctx().trx.selectFrom('catalog_item').select(['code', 'charge_type', 'status']).where('id', '=', itemId).executeTakeFirst();
    if (!item) throw new NotFoundError('Catalogue item', itemId);
    if (item.charge_type !== chargeType) {
      throw new ValidationError(`${item.code} is a ${item.charge_type} item; this needs a ${chargeType} item`, undefined, 'wrong_charge_type');
    }
    if (item.status === 'retired') throw new ValidationError(`${item.code} is retired`, undefined, 'item_retired');
  }

  private async itemNames(ids: string[]): Promise<Map<string, { code: string; name: string }>> {
    if (!ids.length) return new Map();
    const { trx } = ctx();
    const rows = await trx
      .selectFrom('catalog_item as i')
      .leftJoin('catalog_item_translation as t', (j) => j.onRef('t.item_id', '=', 'i.id').on('t.lang', '=', 'hr'))
      .select(['i.id', 'i.code', 't.name'])
      .where('i.id', 'in', [...new Set(ids)])
      .execute();
    return new Map(rows.map((r) => [r.id, { code: r.code, name: r.name ?? r.code }]));
  }

  private baseQuery() {
    return ctx()
      .trx.selectFrom('contract')
      .innerJoin('customer', 'customer.id', 'contract.customer_id')
      .innerJoin('billing_account', 'billing_account.id', 'contract.billing_account_id')
      .selectAll('contract')
      .select(['customer.legal_name as customer_name', 'billing_account.code as billing_account_code']);
  }
}

function toView(r: ContractRow & { customer_name: string; billing_account_code: string }): ContractView {
  return {
    id: r.id,
    number: r.number,
    title: r.title,
    customerId: r.customer_id,
    customerName: r.customer_name,
    billingAccountId: r.billing_account_id,
    billingAccountCode: r.billing_account_code,
    currency: r.currency,
    startDate: r.start_date,
    endDate: r.end_date,
    billingFrequency: r.billing_frequency,
    proration: r.proration,
    poNumber: r.po_number,
    poValidTo: r.po_valid_to,
    status: r.status,
  };
}

function discountView(d: DiscountRow) {
  return { id: d.id, kind: d.kind, value: d.value, appliesTo: d.applies_to, validFrom: d.valid_from, validTo: d.valid_to, label: d.label };
}

function checkDates(from: string, to: string | null): void {
  if (to !== null && to < from) throw new ValidationError(`The end date ${to} is before the start date ${from}`, undefined, 'dates_reversed');
}

/** Lines and charges must fall inside the contract's own dates. */
export function checkWithinContract(contract: Pick<ContractRow, 'start_date' | 'end_date' | 'number'>, from: string, to: string | null): void {
  checkDates(from, to);
  if (from < contract.start_date) throw new ValidationError(`${from} is before contract ${contract.number} starts (${contract.start_date})`, undefined, 'outside_contract');
  if (contract.end_date && (to === null || to > contract.end_date)) {
    throw new ValidationError(`Contract ${contract.number} ends on ${contract.end_date}; give an end date on or before it`, undefined, 'outside_contract');
  }
}

function pick(row: ContractRow, input: UpdateDraftInput): Record<string, unknown> {
  const map: Record<string, keyof ContractRow> = { billingAccountId: 'billing_account_id', number: 'number', title: 'title', startDate: 'start_date', endDate: 'end_date', billingFrequency: 'billing_frequency', proration: 'proration', poNumber: 'po_number', poValidTo: 'po_valid_to' };
  return Object.fromEntries(Object.keys(input).filter((k) => map[k]).map((k) => [k, row[map[k]!]]));
}
