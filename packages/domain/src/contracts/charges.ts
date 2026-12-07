import type { IsoDate } from '../common/dates.js';
import { dec, Decimal, roundTo } from '../money/decimal.js';
import { Money } from '../money/money.js';
import { daysIn, overlap, type Period } from './periods.js';

/**
 * What happens when a recurring line covers only part of a billing period (a seat added mid-month,
 * a line ended early).
 *  - daily: charge the share of days the line was active (15 of 30 days = 50 %).
 *  - none:  charge the full period whenever the line is active on any day of it.
 * The commercial policy for mid-period changes is still open (gap review H5, question Q6); the
 * contract chooses one, and `daily` is the default.
 */
export const PRORATION_POLICIES = ['daily', 'none'] as const;
export type ProrationPolicy = (typeof PRORATION_POLICIES)[number];

export interface RecurringLineInput {
  lineId: string;
  itemId: string;
  quantity: string;
  /** Price for one unit for the whole billing period, already resolved (contract override or catalogue). */
  unitPrice: string;
  /** Line discount in percent (e.g. "30" for 30 %), or null. */
  discountPercent: string | null;
  startDate: IsoDate;
  endDate: IsoDate | null;
}

export interface RecurringCharge {
  lineId: string;
  itemId: string;
  /** The part of the billing period the line was active. */
  servicePeriod: Period;
  quantity: string;
  unitPrice: string;
  /** Share of the period charged, e.g. "0.5" for 15 of 30 days. */
  fraction: string;
  discountPercent: string | null;
  /** quantity × unit price × fraction, before discount. */
  grossAmount: string;
  discountAmount: string;
  /** Net line amount after the line discount, rounded to the currency's minor unit. */
  netAmount: string;
  /** Plain-language working, shown on the invoice preview (spec §4.2: preview explains every amount). */
  explanation: string;
}

/**
 * Recurring charges for one billing period. Lines not active in the period are skipped.
 * Rounding: see lineAmounts.
 */
export function recurringCharges(lines: readonly RecurringLineInput[], period: Period, policy: ProrationPolicy, currency: string): RecurringCharge[] {
  const charges: RecurringCharge[] = [];
  for (const line of lines) {
    const active = overlap(period, line.startDate, line.endDate);
    if (!active) continue;

    const activeDays = daysIn(active);
    const periodDays = daysIn(period);
    const partial = activeDays < periodDays;
    const fraction = policy === 'daily' && partial ? new Decimal(activeDays).dividedBy(periodDays) : new Decimal(1);

    const { gross, discount, net } = lineAmounts(line.quantity, line.unitPrice, fraction, line.discountPercent, currency);

    const parts = [`${dec(line.quantity).toFixed()} × ${dec(line.unitPrice).toFixed()}`];
    if (!fraction.equals(1)) parts.push(`× ${activeDays}/${periodDays} days`);
    if (line.discountPercent) parts.push(`− ${dec(line.discountPercent).toFixed()} %`);

    charges.push({
      lineId: line.lineId,
      itemId: line.itemId,
      servicePeriod: active,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      // Keep the fraction readable in the snapshot; 10 places is far below a cent at any realistic amount.
      fraction: roundTo(fraction, 10).toFixed(),
      discountPercent: line.discountPercent,
      grossAmount: gross.toFixed(),
      discountAmount: discount.toFixed(),
      netAmount: net.toFixed(),
      explanation: parts.join(' '),
    });
  }
  return charges;
}

/**
 * Gross, discount and net for one line. The gross amount and the discount are each rounded to the
 * minor unit and net = gross - discount, so the three printed amounts always add up.
 */
export function lineAmounts(quantity: string, unitPrice: string, fraction: Decimal, discountPercent: string | null, currency: string): { gross: Money; discount: Money; net: Money } {
  const gross = Money.of(dec(quantity).times(unitPrice).times(fraction), currency).round();
  const discount = discountPercent ? gross.times(dec(discountPercent).dividedBy(100)).round() : Money.zero(currency);
  return { gross, discount, net: gross.minus(discount) };
}

/** Amounts for a one-time charge (setup fee, implementation): quantity × price, less any line discount. */
export function oneTimeAmounts(quantity: string, unitPrice: string, discountPercent: string | null, currency: string): { gross: string; discount: string; net: string; explanation: string } {
  const { gross, discount, net } = lineAmounts(quantity, unitPrice, new Decimal(1), discountPercent, currency);
  const explanation = `${dec(quantity).toFixed()} × ${dec(unitPrice).toFixed()}` + (discountPercent ? ` − ${dec(discountPercent).toFixed()} %` : '');
  return { gross: gross.toFixed(), discount: discount.toFixed(), net: net.toFixed(), explanation };
}

/** Converts a catalogue price per its own billing period into a price per contract period (e.g. monthly price × 3 for a quarter). */
export function priceForPeriod(unitPrice: string, priceMonths: number, contractMonths: number): string {
  if (priceMonths === contractMonths) return dec(unitPrice).toFixed();
  return dec(unitPrice).times(contractMonths).dividedBy(priceMonths).toFixed();
}
