import { dec, Decimal } from '../money/decimal.js';
import { Money } from '../money/money.js';
import { computeTotals, type DocumentTotals } from '../tax/totals.js';
import type { VatCategory } from '../tax/types.js';

/**
 * Storno and credit notes for an issued invoice (spec §4.4.2). Pure arithmetic: which amounts a
 * correction document carries, given the original lines and what earlier corrections already
 * reversed. Correction amounts are negative (spec: storno 384 and credit note 381 carry negative
 * amounts); the tax is recomputed per category like any document, so a full storno is the exact
 * mirror of the original (half-up rounding is symmetric around zero).
 */

export interface CorrectableLine {
  lineId: string;
  quantity: string;
  netAmount: string;
  invoiceDiscount: string;
  taxableAmount: string;
  vatCategory: VatCategory;
  vatRate: string;
  exemptionCode: string | null;
  /** Sums over earlier corrections of this line, as stored (zero or negative). */
  corrected: { quantity: string; netAmount: string; invoiceDiscount: string; taxableAmount: string };
}

export type CorrectionRequest =
  /** Reverse everything not yet reversed. */
  | { kind: 'storno'; scope: 'full' }
  /** Reverse some quantity of some lines, e.g. 3 of 10 seats. */
  | { kind: 'storno'; scope: 'partial'; lines: { lineId: string; quantity: string }[] }
  /** Give money back on some lines (a price reduction or goodwill), as taxable amounts. */
  | { kind: 'credit_note'; lines: { lineId: string; amount: string }[] };

export interface CorrectionLine {
  lineId: string;
  /** Negative; a credit note line has quantity -1 (the amount is the price). */
  quantity: string;
  netAmount: string;
  invoiceDiscount: string;
  taxableAmount: string;
}

export interface CorrectionPlan {
  lines: CorrectionLine[];
  totals: DocumentTotals;
}

export class CorrectionError extends Error {
  constructor(
    readonly code: 'nothing_to_correct' | 'unknown_line' | 'over_correction' | 'invalid_amount' | 'duplicate_line',
    message: string,
  ) {
    super(message);
  }
}

interface Remaining {
  quantity: Decimal;
  net: Decimal;
  discount: Decimal;
  taxable: Decimal;
}

function remainingOf(l: CorrectableLine): Remaining {
  return {
    quantity: dec(l.quantity).plus(dec(l.corrected.quantity)),
    net: dec(l.netAmount).plus(dec(l.corrected.netAmount)),
    discount: dec(l.invoiceDiscount).plus(dec(l.corrected.invoiceDiscount)),
    taxable: dec(l.taxableAmount).plus(dec(l.corrected.taxableAmount)),
  };
}

const cents = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const neg = (d: Decimal, places = 2) => d.negated().toFixed(places);

/** What is still correctable on each line: quantity and taxable amount not yet reversed. */
export function remainingCorrectable(lines: readonly CorrectableLine[]): { lineId: string; quantity: string; taxableAmount: string }[] {
  return lines.map((l) => {
    const r = remainingOf(l);
    return { lineId: l.lineId, quantity: r.quantity.toFixed(), taxableAmount: r.taxable.toFixed(2) };
  });
}

export function planCorrection(lines: readonly CorrectableLine[], request: CorrectionRequest, currency: string): CorrectionPlan {
  const byId = new Map(lines.map((l) => [l.lineId, l]));
  const out: CorrectionLine[] = [];
  const seen = new Set<string>();
  const pick = (lineId: string) => {
    const l = byId.get(lineId);
    if (!l) throw new CorrectionError('unknown_line', `Line ${lineId} is not on this invoice`);
    if (seen.has(lineId)) throw new CorrectionError('duplicate_line', `Line ${lineId} is listed twice`);
    seen.add(lineId);
    return l;
  };

  if (request.kind === 'storno' && request.scope === 'full') {
    for (const l of lines) {
      const r = remainingOf(l);
      if (r.taxable.isZero() && r.quantity.isZero()) continue;
      out.push({ lineId: l.lineId, quantity: neg(r.quantity, 6), netAmount: neg(r.net), invoiceDiscount: neg(r.discount), taxableAmount: neg(r.taxable) });
    }
  } else if (request.kind === 'storno') {
    for (const req of request.lines) {
      const l = pick(req.lineId);
      const r = remainingOf(l);
      const q = parsePositive(req.quantity, 'quantity');
      if (q.greaterThan(r.quantity)) throw new CorrectionError('over_correction', `Only ${r.quantity.toFixed()} of line ${l.lineId} can still be reversed (asked ${q.toFixed()})`);
      if (q.equals(r.quantity)) {
        // The last part takes exactly what is left, so the line nets to zero without rounding residue.
        out.push({ lineId: l.lineId, quantity: neg(q, 6), netAmount: neg(r.net), invoiceDiscount: neg(r.discount), taxableAmount: neg(r.taxable) });
        continue;
      }
      const share = q.dividedBy(dec(l.quantity));
      const net = cents(dec(l.netAmount).times(share));
      const discount = cents(dec(l.invoiceDiscount).times(share));
      const taxable = net.minus(discount);
      if (taxable.greaterThan(r.taxable)) throw new CorrectionError('over_correction', `Line ${l.lineId} has only ${r.taxable.toFixed(2)} left to reverse`);
      out.push({ lineId: l.lineId, quantity: neg(q, 6), netAmount: neg(net), invoiceDiscount: neg(discount), taxableAmount: neg(taxable) });
    }
  } else {
    for (const req of request.lines) {
      const l = pick(req.lineId);
      const r = remainingOf(l);
      const amount = parsePositive(req.amount, 'amount');
      if (amount.decimalPlaces() > 2) throw new CorrectionError('invalid_amount', `Amount ${req.amount} has more than 2 decimals`);
      if (amount.greaterThan(r.taxable)) throw new CorrectionError('over_correction', `Line ${l.lineId} has only ${r.taxable.toFixed(2)} left to credit (asked ${amount.toFixed(2)})`);
      // The credit is on the taxable amount: no share of invoice discounts, quantity -1 at that price.
      out.push({ lineId: l.lineId, quantity: '-1.000000', netAmount: neg(amount), invoiceDiscount: '0.00', taxableAmount: neg(amount) });
    }
  }

  if (!out.length) throw new CorrectionError('nothing_to_correct', 'Nothing is left to correct on this invoice');
  const totals = computeTotals(
    out.map((c) => {
      const l = byId.get(c.lineId)!;
      return { net: Money.of(c.taxableAmount, currency), category: l.vatCategory, rate: l.vatRate, exemptionCode: l.exemptionCode };
    }),
    currency,
  );
  return { lines: out, totals };
}

function parsePositive(value: string, what: string): Decimal {
  let d: Decimal;
  try {
    d = dec(value);
  } catch {
    throw new CorrectionError('invalid_amount', `The ${what} "${value}" is not a number`);
  }
  if (!d.greaterThan(0)) throw new CorrectionError('invalid_amount', `The ${what} must be more than zero`);
  return d;
}
