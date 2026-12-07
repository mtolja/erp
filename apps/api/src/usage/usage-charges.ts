import { Injectable } from '@nestjs/common';
import { aggregateSnapshots, monthPeriod, overlap, rateUsage, sumQuantities, type BillingMonth, type RatedStep, type RatingRule, type Tier } from '@erp/domain';
import { ctx } from '../infra/db/context.js';

/** The usage of one contract usage line for one month, priced: one or more future invoice lines. */
export interface UsageChargeGroup {
  usageLineId: string;
  itemId: string;
  itemCode: string;
  unitCode: string;
  whtType: string;
  note: string;
  periodStart: string;
  periodEnd: string;
  /** Records this group bills; the run links them to the group's first invoice line. */
  recordIds: string[];
  measured: string;
  lateRecords: number;
  steps: RatedStep[];
}

export interface UsageProblem {
  severity: 'block' | 'warn';
  code: string;
  message: string;
}

export interface MonthUsage {
  groups: UsageChargeGroup[];
  problems: UsageProblem[];
}

/**
 * Works out the usage a contract bills for one month (spec §4.3, §4.4 step 1). Usage is billed
 * for the run's month **[Guess: in arrears, by Zagreb calendar day of the usage]**. Accepted
 * records not billed yet that are older than the month (released from quarantine, or never billed)
 * are added to the month and named in the explanation. Never writes anything.
 */
@Injectable()
export class UsageCharges {
  async forMonth(contractId: string, month: BillingMonth): Promise<MonthUsage> {
    const { trx } = ctx();
    const contract = await trx.selectFrom('contract').select(['id', 'number', 'billing_account_id', 'currency']).where('id', '=', contractId).executeTakeFirstOrThrow();
    const period = monthPeriod(month);
    const lines = await trx
      .selectFrom('contract_usage_line as u')
      .innerJoin('catalog_item as i', 'i.id', 'u.item_id')
      .selectAll('u')
      .select(['i.code', 'i.unit_code', 'i.wht_type'])
      .where('u.contract_id', '=', contractId)
      .execute();
    const groups: UsageChargeGroup[] = [];
    const problems: UsageProblem[] = [];

    for (const line of lines) {
      const active = overlap(period, line.start_date, line.end_date);
      if (!active) continue;
      if (line.billed_through && active.end <= line.billed_through) continue;
      if (await this.billedElsewhere(contract.billing_account_id, line.item_id, contractId, active)) {
        problems.push({ severity: 'block', code: 'usage_line_ambiguous', message: `${contract.number}: another active contract of the same billing account also bills ${line.code} in ${month}; usage would be billed twice` });
        continue;
      }
      const meter = await trx
        .selectFrom('meter_item as m')
        .innerJoin('meter as mt', 'mt.id', 'm.meter_id')
        .select(['mt.code', 'mt.mode', 'mt.aggregation'])
        .where('m.item_id', '=', line.item_id)
        .executeTakeFirst();
      if (!meter) {
        problems.push({ severity: 'warn', code: 'usage_no_meter', message: `${contract.number}: ${line.code} is on the contract but no meter feeds it` });
        continue;
      }

      // Event records count from the usage line's first day; every unbilled snapshot up to the end
      // of the month is evidence of the level billed (the one before the month sets its first day).
      const unbilled = await trx
        .selectFrom('usage_record')
        .select(['id', 'quantity', 'usage_day', 'occurred_at'])
        .where('billing_account_id', '=', contract.billing_account_id)
        .where('item_id', '=', line.item_id)
        .where('state', '=', 'accepted')
        .where('billed_at', 'is', null)
        .$if(meter.mode === 'event', (q) => q.where('usage_day', '>=', line.start_date))
        .where('usage_day', '<=', active.end)
        .execute();

      let measured: string;
      if (meter.mode === 'event') {
        measured = sumQuantities(unbilled.map((r) => r.quantity!));
      } else {
        // Snapshots: every point up to the end of the month counts, billed or not; the last
        // one before the month sets the quantity on its first day.
        const points = await trx
          .selectFrom('usage_record')
          .select(['usage_day', 'occurred_at', 'quantity'])
          .where('billing_account_id', '=', contract.billing_account_id)
          .where('item_id', '=', line.item_id)
          .where('state', '=', 'accepted')
          .where('usage_day', '<=', active.end)
          .execute();
        measured = aggregateSnapshots(points.map((p) => ({ day: p.usage_day!, at: p.occurred_at!.toISOString(), quantity: p.quantity! })), meter.aggregation as 'max' | 'last' | 'daily_average', active.start, active.end);
      }
      if (unbilled.length === 0 && meter.mode === 'event') continue;

      const rule = await this.rule(line, contract.currency, active.start);
      if (!rule) {
        problems.push({ severity: 'block', code: 'no_price', message: `${contract.number}: ${line.code} has no ${contract.currency} usage price on ${active.start}; add a catalogue price or a contract price` });
        continue;
      }
      const rated = rateUsage(measured, rule);
      const lateRecords = meter.mode === 'event' ? unbilled.filter((r) => r.usage_day! < active.start).length : 0;
      groups.push({
        usageLineId: line.id,
        itemId: line.item_id,
        itemCode: line.code,
        unitCode: line.unit_code,
        whtType: line.wht_type,
        note: line.note,
        periodStart: active.start,
        periodEnd: active.end,
        recordIds: unbilled.map((r) => r.id),
        measured: rated.measured,
        lateRecords,
        steps: rated.steps,
      });
    }

    problems.push(...(await this.unbilledElsewhere(contract.billing_account_id, contract.number, lines.map((l) => l.item_id), period.end)));
    return { groups, problems };
  }

  /** The contract price wins; otherwise the catalogue usage price (flat or tiered) valid on the day. */
  private async rule(line: { item_id: string; unit_price: string | null; included_quantity: string; discount_percent: string | null; minimum_charge: string | null }, currency: string, date: string): Promise<RatingRule | null> {
    const base = { includedQuantity: line.included_quantity, discountPercent: line.discount_percent, minimumCharge: line.minimum_charge };
    const price = await ctx()
      .trx.selectFrom('price_version')
      .select(['unit_price', 'tiers', 'tier_mode', 'quantity_rounding'])
      .where('item_id', '=', line.item_id)
      .where('price_book', '=', 'standard')
      .where('currency', '=', currency)
      .where('valid_from', '<=', date)
      .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>=', date)]))
      .executeTakeFirst();
    if (line.unit_price !== null) return { ...base, unitPrice: line.unit_price, tiers: null, tierMode: 'graduated', quantityRounding: price?.quantity_rounding ?? 'none' };
    if (!price) return null;
    return { ...base, unitPrice: price.unit_price, tiers: (price.tiers as Tier[] | null) ?? null, tierMode: price.tier_mode, quantityRounding: price.quantity_rounding };
  }

  private async billedElsewhere(billingAccountId: string, itemId: string, contractId: string, period: { start: string; end: string }): Promise<boolean> {
    const other = await ctx()
      .trx.selectFrom('contract_usage_line as u')
      .innerJoin('contract as c', 'c.id', 'u.contract_id')
      .select('u.id')
      .where('c.billing_account_id', '=', billingAccountId)
      .where('c.status', '=', 'active')
      .where('c.id', '!=', contractId)
      .where('u.item_id', '=', itemId)
      .where('u.start_date', '<=', period.end)
      .where((eb) => eb.or([eb('u.end_date', 'is', null), eb('u.end_date', '>=', period.start)]))
      .executeTakeFirst();
    return Boolean(other);
  }

  /**
   * Usage the account sent for items its contract does not bill, and records waiting in
   * quarantine: shown on the preview so nothing is dropped silently (spec §4.3).
   */
  private async unbilledElsewhere(billingAccountId: string, contractNumber: string, billedItems: string[], end: string): Promise<UsageProblem[]> {
    const { trx } = ctx();
    const problems: UsageProblem[] = [];
    let q = trx
      .selectFrom('usage_record as r')
      .innerJoin('catalog_item as i', 'i.id', 'r.item_id')
      .select(['i.code', (e) => e.fn.countAll<string>().as('n')])
      .where('r.billing_account_id', '=', billingAccountId)
      .where('r.state', '=', 'accepted')
      .where('r.billed_at', 'is', null)
      .where('r.usage_day', '<=', end)
      .groupBy('i.code');
    if (billedItems.length) q = q.where('r.item_id', 'not in', billedItems);
    for (const r of await q.execute()) {
      problems.push({ severity: 'warn', code: 'usage_not_on_contract', message: `${contractNumber}: ${r.n} usage record(s) for ${r.code} are not billed because the contract has no usage line for it` });
    }
    const waiting = await trx.selectFrom('usage_record').select((e) => e.fn.countAll<string>().as('n')).where('billing_account_id', '=', billingAccountId).where('state', '=', 'quarantined').executeTakeFirstOrThrow();
    if (Number(waiting.n) > 0) problems.push({ severity: 'warn', code: 'usage_quarantined', message: `${contractNumber}: ${waiting.n} usage record(s) wait in quarantine and are not on this invoice` });
    return problems;
  }
}
