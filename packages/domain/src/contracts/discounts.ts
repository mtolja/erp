import type { IsoDate } from '../common/dates.js';
import { dec } from '../money/decimal.js';
import { Money } from '../money/money.js';
import { overlap, type Period } from './periods.js';

/**
 * Invoice-level discount from a contract, e.g. "loyalty discount EUR 300 a month on the maintenance
 * invoice". `appliesTo` names the invoice of a split group it belongs to (spec §4.2: a discount
 * applies per invoice, never across the two legal documents); `all` means every invoice.
 */
export const DISCOUNT_KINDS = ['percent', 'fixed'] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];
export const DISCOUNT_TARGETS = ['all', 'licences', 'services'] as const;
export type DiscountTarget = (typeof DISCOUNT_TARGETS)[number];

export interface InvoiceDiscount {
  id: string;
  kind: DiscountKind;
  /** Percent ("5") or an amount in the contract currency ("300.00"). */
  value: string;
  appliesTo: DiscountTarget;
  validFrom: IsoDate;
  validTo: IsoDate | null;
  label: string;
}

export function discountsInPeriod(discounts: readonly InvoiceDiscount[], period: Period): InvoiceDiscount[] {
  return discounts.filter((d) => overlap(period, d.validFrom, d.validTo) !== undefined);
}

export interface AllocatedDiscount {
  discountId: string;
  /** Total discount actually given (a fixed discount larger than the invoice is capped). */
  total: string;
  capped: boolean;
  /** One amount per line, in the order given, adding up exactly to `total`. */
  perLine: string[];
}

/**
 * Spreads an invoice-level discount over the invoice's line net amounts, pro rata (spec §4.2 [Guess]),
 * so each line's VAT base, KPD line and WHT type stay correct.
 */
export function allocateInvoiceDiscount(discount: InvoiceDiscount, lineNets: readonly string[], currency: string): AllocatedDiscount {
  const invoiceNet = Money.sum(lineNets.map((n) => Money.of(n, currency)), currency);
  if (!invoiceNet.isPositive()) return { discountId: discount.id, total: Money.zero(currency).toFixed(), capped: false, perLine: lineNets.map(() => Money.zero(currency).toFixed()) };

  let total = discount.kind === 'percent' ? invoiceNet.times(dec(discount.value).dividedBy(100)).round() : Money.of(discount.value, currency).round();
  const capped = total.compare(invoiceNet) > 0;
  if (capped) total = invoiceNet;

  const weights = lineNets.map((n) => (dec(n).isNegative() ? '0' : n));
  return { discountId: discount.id, total: total.toFixed(), capped, perLine: total.allocate(weights).map((m) => m.toFixed()) };
}
