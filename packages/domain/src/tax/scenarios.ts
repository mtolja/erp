import type { ServiceClass } from '../catalog/catalog.js';
import type { VatCategory } from './types.js';

/**
 * The approved scenario table (gap review C7): for each launch country, customer type and kind of
 * service, the expected outcome. Every change to the rules must keep these passing; a change in
 * the law changes this table in a reviewed pull request first.
 *
 * STATUS: DRAFT, mirrors LAUNCH_RULES until the tax adviser signs it off.
 */
export interface TaxScenario {
  name: string;
  country: string;
  customerType: 'business' | 'consumer';
  vatIdValid: boolean;
  serviceClass: ServiceClass;
  expect: { category: VatCategory; rate: string; wordingKeys: string[] } | { reviewRequired: true };
}

const OWN: ServiceClass[] = ['saas_subscription', 'ai_service', 'bot_service', 'storage_hosting', 'support_maintenance', 'consulting', 'messaging_service'];
const RESOLD: ServiceClass[] = ['telecom_resale', 'messaging_resale'];
const ALL = [...OWN, ...RESOLD];
const NON_EU_LAUNCH = ['RS', 'XK', 'BA', 'MK', 'TR', 'AL', 'ME'];

export const TAX_SCENARIOS: readonly TaxScenario[] = [
  ...ALL.map((sc) => ({ name: `HR business, ${sc}`, country: 'HR', customerType: 'business' as const, vatIdValid: true, serviceClass: sc, expect: { category: 'S' as const, rate: '25', wordingKeys: [] } })),
  ...ALL.map((sc) => ({ name: `SI business with valid VAT ID, ${sc}`, country: 'SI', customerType: 'business' as const, vatIdValid: true, serviceClass: sc, expect: { category: 'AE' as const, rate: '0', wordingKeys: ['vat.reverse_charge_art17'] } })),
  { name: 'SI business without a confirmed VAT ID', country: 'SI', customerType: 'business', vatIdValid: false, serviceClass: 'saas_subscription', expect: { reviewRequired: true } },
  ...NON_EU_LAUNCH.flatMap((country) =>
    ALL.map((sc) => ({ name: `${country} business, ${sc}`, country, customerType: 'business' as const, vatIdValid: false, serviceClass: sc, expect: { category: 'O' as const, rate: '0', wordingKeys: ['vat.outside_scope_art17'] } })),
  ),
  { name: 'HR consumer (B2C is out of launch scope)', country: 'HR', customerType: 'consumer', vatIdValid: false, serviceClass: 'saas_subscription', expect: { reviewRequired: true } },
  { name: 'SI consumer (OSS not configured)', country: 'SI', customerType: 'consumer', vatIdValid: false, serviceClass: 'ai_service', expect: { reviewRequired: true } },
];
