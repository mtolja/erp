/** Country facts used by customer defaults and, later, the tax engine. */

export const EU_COUNTRIES = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'] as const;

/** The nine launch countries (spec §1). Other countries stay in tax review until a tax pack exists. */
export const LAUNCH_COUNTRIES = ['HR', 'SI', 'RS', 'XK', 'BA', 'MK', 'TR', 'AL', 'ME'] as const;

/** Customers in these countries withhold tax on licence payments (spec §4.5.3, confirmed 7 Dec 2026). */
export const WHT_COUNTRIES = ['RS', 'XK', 'BA', 'MK', 'TR', 'AL', 'ME'] as const;

export function isEuCountry(country: string): boolean {
  return (EU_COUNTRIES as readonly string[]).includes(country);
}

export function isLaunchCountry(country: string): boolean {
  return (LAUNCH_COUNTRIES as readonly string[]).includes(country);
}

export function isWhtCountry(country: string): boolean {
  return (WHT_COUNTRIES as readonly string[]).includes(country);
}

export function isCountryCode(value: string): boolean {
  return /^[A-Z]{2}$/.test(value);
}

export type DeliveryRoute = 'mer' | 'email' | 'post';
export type SplitProfile = 'combined' | 'wht_split';

/**
 * Defaults for a new customer, from the spec: Croatian customers get MER and Croatian;
 * everyone else email and English (§4.7, §4.6); WHT countries get the two-invoice split
 * (§4.4, marked [Guess] in the spec). All can be changed per customer.
 */
export function customerDefaults(country: string): { language: 'hr' | 'en'; deliveryRoute: DeliveryRoute; splitProfile: SplitProfile } {
  return {
    language: country === 'HR' ? 'hr' : 'en',
    deliveryRoute: country === 'HR' ? 'mer' : 'email',
    splitProfile: isWhtCountry(country) ? 'wht_split' : 'combined',
  };
}

export interface TaxIdentityInput {
  country: string;
  oib?: string | null;
  vatId?: string | null;
  taxId?: string | null;
}

export interface FieldProblem {
  field: string;
  message: string;
}
