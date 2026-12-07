import { isServiceClass } from '../catalog/catalog.js';
import { isEuCountry } from '../parties/countries.js';
import type { ReviewReason, TaxDecision, TaxInput, TaxRule, TaxRuleSet } from './types.js';

/**
 * The in-house tax engine (spec §4.5.1). It picks the one rule that fits a line; it never guesses.
 * Unknown country, unknown service, a missing VIES confirmation or two equally good rules all
 * return `review_required`, which blocks finalization ("never silently default to zero tax").
 *
 * Specificity: a rule for the buyer's own country beats a group rule (EU_OTHER / NON_EU); a rule
 * that names the service class beats a '*' rule. Two rules at the same specificity are a conflict.
 */
export function determineTax(ruleSet: TaxRuleSet | undefined, input: TaxInput): TaxDecision {
  const review = (reasons: ReviewReason[], message: string): TaxDecision => ({
    status: 'review_required',
    ruleSetVersion: ruleSet?.version ?? null,
    reasons,
    message,
    evidence: input,
  });

  if (!ruleSet) return review(['no_rule_set'], `No approved tax rule set is valid on ${input.taxPointDate}`);
  if (input.sellerCountry !== 'HR') return review(['unsupported_seller'], 'Only a Croatian seller is supported at launch');
  if (!isServiceClass(input.serviceClass)) return review(['unknown_service_class'], `Unknown service class "${input.serviceClass}"`);

  const candidates = ruleSet.rules
    .filter((r) => r.customerType === input.buyer.customerType)
    .filter((r) => regionMatches(r.region, input.buyer.country))
    .filter((r) => r.serviceClasses === '*' || (r.serviceClasses as readonly string[]).includes(input.serviceClass))
    .map((r) => ({ rule: r, score: specificity(r, input.buyer.country) }))
    .sort((a, b) => b.score - a.score);

  const best = candidates[0];
  if (!best) {
    return review(['no_matching_rule'], `No tax rule covers a ${input.buyer.customerType} buyer in ${input.buyer.country} for ${input.serviceClass}`);
  }
  const tied = candidates.filter((c) => c.score === best.score);
  if (tied.length > 1) {
    return review(['conflicting_rules'], `Rules ${tied.map((c) => c.rule.id).join(', ')} both apply; the rule set needs fixing`);
  }
  const rule = best.rule;
  if (rule.requiresValidVatId && !input.buyer.vatIdValid) {
    return review(['vat_id_not_valid'], `Rule ${rule.id} needs a VAT ID confirmed in VIES; check the customer's VAT ID first`);
  }
  return {
    status: 'decided',
    ruleSetVersion: ruleSet.version,
    ruleId: rule.id,
    category: rule.category,
    rate: rule.rate,
    wordingKeys: rule.wordingKeys,
    exemptionCode: rule.exemptionCode ?? null,
    rationale: rule.rationale,
    legalBasis: rule.legalBasis,
    evidence: input,
  };
}

function regionMatches(region: string, buyerCountry: string): boolean {
  if (region === 'EU_OTHER') return isEuCountry(buyerCountry) && buyerCountry !== 'HR';
  if (region === 'NON_EU') return !isEuCountry(buyerCountry);
  return region === buyerCountry;
}

function specificity(rule: TaxRule, buyerCountry: string): number {
  return (rule.region === buyerCountry ? 2 : 0) + (rule.serviceClasses === '*' ? 0 : 1);
}

/** Pick the rule set in force on a date: the one with the latest start on or before it. */
export function ruleSetOn(sets: readonly TaxRuleSet[], date: string): TaxRuleSet | undefined {
  return [...sets].filter((s) => s.validFrom <= date).sort((a, b) => b.validFrom.localeCompare(a.validFrom) || b.version - a.version)[0];
}

/** Structural checks run before a rule set can be proposed. */
export function validateRuleSet(rules: readonly TaxRule[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const r of rules) {
    if (ids.has(r.id)) problems.push(`Duplicate rule id ${r.id}`);
    ids.add(r.id);
    if (!/^\d+(\.\d+)?$/.test(r.rate)) problems.push(`Rule ${r.id}: rate must be a decimal string`);
    if (r.category !== 'S' && r.rate !== '0') problems.push(`Rule ${r.id}: category ${r.category} must have rate 0`);
    if (r.category === 'S' && r.rate === '0') problems.push(`Rule ${r.id}: standard-rated rule with rate 0`);
    if (r.category === 'AE' && !r.wordingKeys.length) problems.push(`Rule ${r.id}: reverse charge needs its invoice wording`);
    if (r.serviceClasses !== '*') for (const sc of r.serviceClasses) if (!isServiceClass(sc)) problems.push(`Rule ${r.id}: unknown service class ${sc}`);
    if (!r.rationale.trim() || !r.legalBasis.trim()) problems.push(`Rule ${r.id}: rationale and legal basis are required`);
  }
  return problems;
}
