import { isEuCountry, type FieldProblem, type TaxIdentityInput } from './countries.js';
import { isPlausibleEuVatId, isValidOib, normalizeVatId } from './identifiers.js';

/**
 * Which tax identifiers a B2B customer needs, by country (gap review H14: data must be right before
 * the first run). Croatia: OIB. Other EU: VAT ID (checked in VIES). Outside the EU: local tax ID.
 */
export function checkTaxIdentity(c: TaxIdentityInput): FieldProblem[] {
  const problems: FieldProblem[] = [];
  if (c.country === 'HR') {
    if (!c.oib) problems.push({ field: 'oib', message: 'A Croatian customer needs an OIB' });
    else if (!isValidOib(c.oib)) problems.push({ field: 'oib', message: 'The OIB check digit is wrong' });
    if (c.vatId && normalizeVatId(c.vatId) !== `HR${c.oib}`) problems.push({ field: 'vatId', message: 'A Croatian VAT ID is HR followed by the OIB' });
  } else if (isEuCountry(c.country)) {
    if (!c.vatId) problems.push({ field: 'vatId', message: 'An EU business customer needs a VAT ID' });
    else if (!isPlausibleEuVatId(c.vatId, c.country)) problems.push({ field: 'vatId', message: `This does not look like a ${c.country} VAT ID` });
  } else if (!c.taxId) {
    problems.push({ field: 'taxId', message: 'A customer outside the EU needs a local tax number' });
  }
  return problems;
}
