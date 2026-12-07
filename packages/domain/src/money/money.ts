import { Decimal, dec, roundTo, type DecimalInput, type RoundingMode } from './decimal.js';
import { isCurrencyCode, minorUnits, type CurrencyCode } from './currency.js';

/**
 * An exact amount in one currency. Immutable. Arithmetic keeps full precision;
 * call `round()` at the points where the business rules say rounding happens
 * (line total, tax per rate, document total).
 */
export class Money {
  private constructor(
    readonly amount: Decimal,
    readonly currency: CurrencyCode,
  ) {}

  static of(amount: DecimalInput, currency: string): Money {
    if (!isCurrencyCode(currency)) throw new RangeError(`Unsupported currency: ${currency}`);
    return new Money(dec(amount), currency);
  }

  static zero(currency: string): Money {
    return Money.of('0', currency);
  }

  /** Sum a list of amounts in the same currency; an empty list needs an explicit currency. */
  static sum(items: readonly Money[], currency: string): Money {
    return items.reduce((acc, m) => acc.plus(m), Money.zero(currency));
  }

  private assertSame(other: Money): void {
    if (other.currency !== this.currency) {
      throw new RangeError(`Currency mismatch: ${this.currency} vs ${other.currency}`);
    }
  }

  plus(other: Money): Money {
    this.assertSame(other);
    return new Money(this.amount.plus(other.amount), this.currency);
  }

  minus(other: Money): Money {
    this.assertSame(other);
    return new Money(this.amount.minus(other.amount), this.currency);
  }

  times(factor: DecimalInput): Money {
    return new Money(this.amount.times(dec(factor)), this.currency);
  }

  negate(): Money {
    return new Money(this.amount.negated(), this.currency);
  }

  /** Round to the currency's minor unit (2 places for EUR) unless `places` is given. */
  round(mode: RoundingMode = 'HALF_UP', places: number = minorUnits(this.currency)): Money {
    return new Money(roundTo(this.amount, places, mode), this.currency);
  }

  isZero(): boolean {
    return this.amount.isZero();
  }

  isNegative(): boolean {
    return this.amount.isNegative() && !this.amount.isZero();
  }

  isPositive(): boolean {
    return this.amount.greaterThan(0);
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.amount.equals(other.amount);
  }

  compare(other: Money): -1 | 0 | 1 {
    this.assertSame(other);
    return this.amount.comparedTo(other.amount) as -1 | 0 | 1;
  }

  /**
   * Split this amount into parts proportional to `weights`. Each part is rounded to the minor unit
   * and the parts always add up exactly to the rounded total. Used to spread an invoice-level
   * discount over the lines (spec §4.2), so each line keeps a correct VAT base.
   *
   * Method ("largest remainder"):
   *   1. give every part its exact share, rounded down to whole cents;
   *   2. hand out the cents still missing, one each, to the parts that lost the most when rounding down.
   */
  allocate(weights: readonly DecimalInput[]): Money[] {
    if (weights.length === 0) throw new RangeError('allocate needs at least one weight');
    const places = minorUnits(this.currency);
    const oneCent = new Decimal(1).dividedBy(new Decimal(10).pow(places));
    const total = roundTo(this.amount, places);

    const weightValues = weights.map((w) => dec(w));
    if (weightValues.some((w) => w.isNegative())) throw new RangeError('allocate weights must not be negative');
    const weightSum = weightValues.reduce((sum, w) => sum.plus(w), new Decimal(0));
    if (weightSum.isZero()) throw new RangeError('allocate weights must not all be zero');

    // Step 1: exact shares, rounded towards zero.
    const exactShares = weightValues.map((w) => total.times(w).dividedBy(weightSum));
    const parts = exactShares.map((share) => roundTo(share, places, 'DOWN'));

    // Step 2: distribute the leftover cents, biggest rounding loss first (ties: earlier line first).
    const allocated = parts.reduce((sum, p) => sum.plus(p), new Decimal(0));
    const leftoverCents = total.minus(allocated).dividedBy(oneCent).abs().toNumber(); // a small whole count, at most weights.length
    const step = total.isNegative() ? oneCent.negated() : oneCent;
    const byLoss = exactShares
      .map((share, index) => ({ index, loss: share.minus(parts[index]!).abs() }))
      .sort((a, b) => b.loss.comparedTo(a.loss) || a.index - b.index);
    for (let i = 0; i < leftoverCents; i++) {
      const target = byLoss[i]!.index;
      parts[target] = parts[target]!.plus(step);
    }

    return parts.map((p) => new Money(p, this.currency));
  }

  /** Plain decimal string with the currency's minor-unit scale, for JSON and the database. */
  toFixed(places: number = minorUnits(this.currency)): string {
    return this.amount.toFixed(places);
  }

  toJSON(): { amount: string; currency: CurrencyCode } {
    return { amount: this.amount.toFixed(), currency: this.currency };
  }

  toString(): string {
    return `${this.toFixed()} ${this.currency}`;
  }
}
