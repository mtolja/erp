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
   * Split this amount into parts proportional to `weights`, so that the parts are
   * rounded to the minor unit and add up exactly to the rounded total (largest remainder).
   * Used to allocate invoice-level discounts to lines (spec §4.2).
   */
  allocate(weights: readonly DecimalInput[]): Money[] {
    if (weights.length === 0) throw new RangeError('allocate needs at least one weight');
    const places = minorUnits(this.currency);
    const total = roundTo(this.amount, places);
    const w = weights.map((x) => dec(x));
    if (w.some((x) => x.isNegative())) throw new RangeError('allocate weights must not be negative');
    const weightSum = w.reduce((a, b) => a.plus(b), new Decimal(0));
    if (weightSum.isZero()) throw new RangeError('allocate weights must not all be zero');
    const unit = new Decimal(1).dividedBy(new Decimal(10).pow(places));
    const raw = w.map((x) => total.times(x).dividedBy(weightSum));
    const parts = raw.map((x) => roundTo(x, places, 'DOWN'));
    let remainder = total.minus(parts.reduce((a, b) => a.plus(b), new Decimal(0)));
    const sign = remainder.isNegative() ? -1 : 1;
    const order = raw
      .map((x, i) => ({ i, frac: x.minus(parts[i]!).abs() }))
      .sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);
    let k = 0;
    while (!remainder.isZero()) {
      const idx = order[k % order.length]!.i;
      parts[idx] = parts[idx]!.plus(unit.times(sign));
      remainder = remainder.minus(unit.times(sign));
      k++;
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
