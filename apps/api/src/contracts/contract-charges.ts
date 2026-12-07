import { Injectable } from '@nestjs/common';
import {
  discountsInPeriod,
  monthPeriod,
  MONTHS_PER_PERIOD,
  oneTimeAmounts,
  overlap,
  periodStartingIn,
  priceForPeriod,
  recurringCharges,
  type BillingMonth,
  type InvoiceDiscount,
  type Period,
  type RecurringCharge,
} from '@erp/domain';
import { ctx } from '../infra/db/context.js';
import { ContractsService } from './contracts.service.js';

export interface ItemFacts {
  itemId: string;
  itemCode: string;
  itemName: string;
  whtType: string;
  groupingCategory: string;
  serviceClass: string;
  unitCode: string;
}

export type RecurringChargeView = RecurringCharge & ItemFacts & { priceSource: 'contract' | 'catalogue'; note: string };
export interface OneTimeChargeView extends ItemFacts {
  chargeId: string;
  chargeDate: string;
  note: string;
  quantity: string;
  unitPrice: string;
  discountPercent: string | null;
  grossAmount: string;
  discountAmount: string;
  netAmount: string;
  explanation: string;
  priceSource: 'contract' | 'catalogue';
}

export interface ChargeProblem {
  code: 'no_price' | 'item_not_active';
  message: string;
  itemCode: string;
}

export interface MonthCharges {
  contractId: string;
  month: BillingMonth;
  currency: string;
  /** The billing period that starts in this month, or null (e.g. the middle month of a quarter). */
  period: Period | null;
  recurring: RecurringChargeView[];
  oneTime: OneTimeChargeView[];
  /** Invoice-level discounts valid in the month; the invoice run allocates them per invoice. */
  discounts: InvoiceDiscount[];
  problems: ChargeProblem[];
}

/**
 * Works out what a contract bills for one month: recurring lines for the period starting that
 * month, one-time charges dated in the month and not yet invoiced, and the discounts in force.
 * The invoice run (and the contract preview) call this; it never writes anything.
 */
@Injectable()
export class ContractCharges {
  constructor(private readonly contracts: ContractsService) {}

  async forMonth(contractId: string, month: BillingMonth): Promise<MonthCharges> {
    const contract = await this.contracts.row(contractId);
    const [lines, charges, discounts] = await Promise.all([this.contracts.lines(contractId), this.contracts.charges(contractId), this.contracts.discounts(contractId)]);
    const items = await this.items([...lines.map((l) => l.item_id), ...charges.map((c) => c.item_id)]);
    const problems: ChargeProblem[] = [];
    const currency = contract.currency;

    // Recurring lines
    const period = periodStartingIn(contract.start_date, contract.billing_frequency, month, contract.end_date) ?? null;
    const recurring: RecurringChargeView[] = [];
    if (period) {
      for (const line of lines) {
        const active = overlap(period, line.start_date, line.end_date);
        if (!active) continue;
        // Already on an issued invoice (the run sets billed_through when it finalizes).
        if (line.billed_through && active.end <= line.billed_through) continue;
        const item = items.get(line.item_id)!;
        this.checkActive(item, active.start, problems);
        let unitPrice = line.unit_price;
        let priceSource: 'contract' | 'catalogue' = 'contract';
        if (unitPrice === null) {
          // A price change applies from the next service period (spec §4.2), so use the price valid when this line's part of the period starts.
          const price = await this.cataloguePrice(line.item_id, currency, active.start);
          if (!price) {
            problems.push({ code: 'no_price', itemCode: item.itemCode, message: `${item.itemCode} has no ${currency} price on ${active.start}` });
            continue;
          }
          unitPrice = priceForPeriod(price.unitPrice, price.months ?? MONTHS_PER_PERIOD[contract.billing_frequency], MONTHS_PER_PERIOD[contract.billing_frequency]);
          priceSource = 'catalogue';
        }
        const [charge] = recurringCharges(
          [{ lineId: line.id, itemId: line.item_id, quantity: line.quantity, unitPrice, discountPercent: line.discount_percent, startDate: line.start_date, endDate: line.end_date }],
          period,
          contract.proration,
          currency,
        );
        if (charge) recurring.push({ ...charge, ...item, priceSource, note: line.note });
      }
    }

    // One-time charges dated in this month and not invoiced yet
    const month_ = monthPeriod(month);
    const oneTime: OneTimeChargeView[] = [];
    for (const c of charges) {
      if (c.invoiced_at || c.charge_date < month_.start || c.charge_date > month_.end) continue;
      const item = items.get(c.item_id)!;
      this.checkActive(item, c.charge_date, problems);
      let unitPrice = c.unit_price;
      let priceSource: 'contract' | 'catalogue' = 'contract';
      if (unitPrice === null) {
        const price = await this.cataloguePrice(c.item_id, currency, c.charge_date);
        if (!price) {
          problems.push({ code: 'no_price', itemCode: item.itemCode, message: `${item.itemCode} has no ${currency} price on ${c.charge_date}` });
          continue;
        }
        unitPrice = price.unitPrice;
        priceSource = 'catalogue';
      }
      const a = oneTimeAmounts(c.quantity, unitPrice, c.discount_percent, currency);
      oneTime.push({ chargeId: c.id, chargeDate: c.charge_date, note: c.note, quantity: c.quantity, unitPrice, discountPercent: c.discount_percent, grossAmount: a.gross, discountAmount: a.discount, netAmount: a.net, explanation: a.explanation, priceSource, ...item });
    }

    const inForce = discountsInPeriod(
      discounts.map((d) => ({ id: d.id, kind: d.kind, value: d.value, appliesTo: d.applies_to, validFrom: d.valid_from, validTo: d.valid_to, label: d.label })),
      month_,
    );
    return { contractId, month, currency, period, recurring, oneTime, discounts: inForce, problems };
  }

  /**
   * What stops a contract from being activated: every line and charge needs an item that is active
   * on its start date and a price (contract or catalogue) in the contract currency on that date.
   */
  async activationProblems(contractId: string): Promise<ChargeProblem[]> {
    const contract = await this.contracts.row(contractId);
    const [lines, charges] = await Promise.all([this.contracts.lines(contractId), this.contracts.charges(contractId)]);
    const items = await this.items([...lines.map((l) => l.item_id), ...charges.map((c) => c.item_id)]);
    const problems: ChargeProblem[] = [];
    const entries = [...lines.map((l) => ({ itemId: l.item_id, date: l.start_date, price: l.unit_price })), ...charges.filter((c) => !c.invoiced_at).map((c) => ({ itemId: c.item_id, date: c.charge_date, price: c.unit_price }))];
    for (const e of entries) {
      const item = items.get(e.itemId)!;
      this.checkActive(item, e.date, problems);
      if (e.price === null && !(await this.cataloguePrice(e.itemId, contract.currency, e.date))) {
        problems.push({ code: 'no_price', itemCode: item.itemCode, message: `${item.itemCode} has no ${contract.currency} price on ${e.date}; add a catalogue price or a contract price` });
      }
    }
    return problems;
  }

  private checkActive(item: ItemFacts & { status: string; activeFrom: string | null; activeTo: string | null }, date: string, problems: ChargeProblem[]): void {
    const active = item.status === 'active' && item.activeFrom !== null && item.activeFrom <= date && (item.activeTo === null || item.activeTo >= date);
    if (!active && !problems.some((p) => p.code === 'item_not_active' && p.itemCode === item.itemCode)) {
      problems.push({ code: 'item_not_active', itemCode: item.itemCode, message: `${item.itemCode} is not an active catalogue item on ${date}` });
    }
  }

  /** The standard price-book price valid on a date, with the number of months it covers (null for one-time prices). */
  async cataloguePrice(itemId: string, currency: string, date: string): Promise<{ unitPrice: string; months: number | null } | undefined> {
    const p = await ctx()
      .trx.selectFrom('price_version')
      .select(['unit_price', 'billing_period'])
      .where('item_id', '=', itemId)
      .where('price_book', '=', 'standard')
      .where('currency', '=', currency)
      .where('valid_from', '<=', date)
      .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>=', date)]))
      .executeTakeFirst();
    if (!p) return undefined;
    return { unitPrice: p.unit_price, months: p.billing_period ? MONTHS_PER_PERIOD[p.billing_period] : null };
  }

  private async items(ids: string[]) {
    const map = new Map<string, ItemFacts & { status: string; activeFrom: string | null; activeTo: string | null }>();
    if (!ids.length) return map;
    const rows = await ctx()
      .trx.selectFrom('catalog_item as i')
      .leftJoin('catalog_item_translation as t', (j) => j.onRef('t.item_id', '=', 'i.id').on('t.lang', '=', 'hr'))
      .select(['i.id', 'i.code', 'i.wht_type', 'i.grouping_category', 'i.service_class', 'i.unit_code', 'i.status', 'i.active_from', 'i.active_to', 't.name'])
      .where('i.id', 'in', [...new Set(ids)])
      .execute();
    for (const r of rows) {
      map.set(r.id, { itemId: r.id, itemCode: r.code, itemName: r.name ?? r.code, whtType: r.wht_type, groupingCategory: r.grouping_category, serviceClass: r.service_class, unitCode: r.unit_code, status: r.status, activeFrom: r.active_from, activeTo: r.active_to });
    }
    return map;
  }
}
