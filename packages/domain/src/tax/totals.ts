import { Decimal, dec } from '../money/decimal.js';
import { Money } from '../money/money.js';
import type { VatCategory } from './types.js';

export interface TaxableLine {
  /** Line net amount, already rounded to the currency's minor unit. */
  net: Money;
  category: VatCategory;
  rate: string;
  exemptionCode: string | null;
}

export interface TaxBreakdownRow {
  category: VatCategory;
  rate: string;
  exemptionCode: string | null;
  taxableAmount: Money;
  taxAmount: Money;
}

export interface DocumentTotals {
  currency: string;
  lineNetTotal: Money;
  taxTotal: Money;
  grandTotal: Money;
  breakdown: TaxBreakdownRow[];
}

/**
 * VAT per category and rate, as EN 16931 requires (BT-116/BT-117): add up the net amounts of all
 * lines in the same category and rate, then apply the rate once and round half-up to the cent.
 * Lines, breakdown and totals therefore always reconcile.
 */
export function computeTotals(lines: readonly TaxableLine[], currency: string): DocumentTotals {
  const groups = new Map<string, TaxBreakdownRow>();
  for (const line of lines) {
    if (line.net.currency !== currency) throw new RangeError(`Line currency ${line.net.currency} differs from document currency ${currency}`);
    const key = `${line.category}|${dec(line.rate).toFixed()}|${line.exemptionCode ?? ''}`;
    const row = groups.get(key) ?? { category: line.category, rate: dec(line.rate).toFixed(), exemptionCode: line.exemptionCode, taxableAmount: Money.zero(currency), taxAmount: Money.zero(currency) };
    row.taxableAmount = row.taxableAmount.plus(line.net);
    groups.set(key, row);
  }
  const breakdown = [...groups.values()]
    .map((row) => ({ ...row, taxAmount: row.taxableAmount.times(dec(row.rate).dividedBy(new Decimal(100))).round() }))
    .sort((a, b) => a.category.localeCompare(b.category) || dec(b.rate).comparedTo(dec(a.rate)));
  const lineNetTotal = Money.sum(lines.map((l) => l.net), currency);
  const taxTotal = Money.sum(breakdown.map((b) => b.taxAmount), currency);
  return { currency, lineNetTotal, taxTotal, grandTotal: lineNetTotal.plus(taxTotal), breakdown };
}
