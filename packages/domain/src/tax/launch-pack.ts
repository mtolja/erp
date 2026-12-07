import type { TaxRule } from './types.js';

/**
 * Launch tax rules for a Croatian VAT-registered seller of B2B electronic and telecom services
 * to the nine launch countries (spec §4.5.1).
 *
 * STATUS: DRAFT, NOT APPROVED. These follow the EU general B2B rule for services (place of supply
 * is where the business customer is established, VAT Directive Art. 44, Croatian VAT Act Art. 17(1)).
 * The tax adviser and CEO/CFO must approve them before production (gap review C7), in particular
 * the treatment of resold telecom outside the EU (use-and-enjoyment rules may differ).
 */
export const LAUNCH_RULES: readonly TaxRule[] = [
  {
    id: 'HR-B2B-STANDARD',
    region: 'HR',
    customerType: 'business',
    serviceClasses: '*',
    category: 'S',
    rate: '25',
    wordingKeys: [],
    rationale: 'Domestic supply of services to a Croatian business: Croatian VAT at the standard rate',
    legalBasis: 'Zakon o PDV-u čl. 38 st. 1 (standardna stopa 25 %)',
  },
  {
    id: 'EU-B2B-REVERSE-CHARGE',
    region: 'EU_OTHER',
    customerType: 'business',
    serviceClasses: '*',
    category: 'AE',
    rate: '0',
    requiresValidVatId: true,
    wordingKeys: ['vat.reverse_charge_art17'],
    exemptionCode: 'VATEX-EU-AE',
    rationale: 'B2B services to a business in another EU country: place of supply is the customer’s country; the customer accounts for VAT (reverse charge)',
    legalBasis: 'Zakon o PDV-u čl. 17 st. 1; Direktiva 2006/112/EZ čl. 44 i čl. 196',
  },
  {
    id: 'NON-EU-B2B-OUTSIDE-SCOPE',
    region: 'NON_EU',
    customerType: 'business',
    serviceClasses: '*',
    category: 'O',
    rate: '0',
    wordingKeys: ['vat.outside_scope_art17'],
    exemptionCode: 'VATEX-EU-O',
    rationale: 'B2B services to a business outside the EU: place of supply is outside Croatia, so no Croatian VAT',
    legalBasis: 'Zakon o PDV-u čl. 17 st. 1; Direktiva 2006/112/EZ čl. 44',
  },
];
