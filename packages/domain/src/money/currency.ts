/** ISO 4217 currencies the platform accepts, with their minor-unit exponent. */
export const CURRENCIES = {
  EUR: 2,
  USD: 2,
  GBP: 2,
  CHF: 2,
  RSD: 2,
  BAM: 2,
  MKD: 2,
  ALL: 2,
  TRY: 2,
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.prototype.hasOwnProperty.call(CURRENCIES, value);
}

export function minorUnits(currency: CurrencyCode): number {
  return CURRENCIES[currency];
}
