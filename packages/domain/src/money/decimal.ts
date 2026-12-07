import { Decimal as DecimalJs } from 'decimal.js';

/**
 * Isolated Decimal constructor for all money and quantity arithmetic.
 * 40 significant digits and ROUND_HALF_UP are explicit so a global change elsewhere cannot leak in.
 */
export const Decimal = DecimalJs.clone({ precision: 40, rounding: DecimalJs.ROUND_HALF_UP, toExpNeg: -30, toExpPos: 40 });
export type Decimal = InstanceType<typeof Decimal>;

/** Values accepted where a decimal is expected. `number` is deliberately excluded. */
export type DecimalInput = string | Decimal | bigint;

const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;

export function dec(value: DecimalInput): Decimal {
  if (typeof value === 'bigint') return new Decimal(value.toString());
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!DECIMAL_PATTERN.test(trimmed)) throw new RangeError(`Not a plain decimal: "${value}"`);
    return new Decimal(trimmed);
  }
  if (value instanceof Decimal) return value;
  throw new TypeError('Decimal input must be a string, bigint or Decimal');
}

export type RoundingMode = 'HALF_UP' | 'HALF_EVEN' | 'DOWN' | 'UP';

const MODES: Record<RoundingMode, DecimalJs.Rounding> = {
  HALF_UP: DecimalJs.ROUND_HALF_UP,
  HALF_EVEN: DecimalJs.ROUND_HALF_EVEN,
  DOWN: DecimalJs.ROUND_DOWN,
  UP: DecimalJs.ROUND_UP,
};

export function roundTo(value: Decimal, places: number, mode: RoundingMode = 'HALF_UP'): Decimal {
  return value.toDecimalPlaces(places, MODES[mode]);
}
