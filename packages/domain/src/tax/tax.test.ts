import { describe, expect, it } from 'vitest';
import { Money } from '../money/money.js';
import { computeTotals, determineTax, LAUNCH_RULES, legalText, ruleSetOn, TAX_SCENARIOS, validateRuleSet, type TaxRuleSet } from './index.js';

const launch: TaxRuleSet = { version: 1, validFrom: '2026-01-01', rules: LAUNCH_RULES };

function input(country: string, serviceClass: string, opts: { customerType?: 'business' | 'consumer'; vatIdValid?: boolean } = {}) {
  return { sellerCountry: 'HR', buyer: { country, customerType: opts.customerType ?? 'business', vatIdValid: opts.vatIdValid ?? false }, serviceClass, taxPointDate: '2027-01-31' };
}

describe('approved scenario table (gap review C7)', () => {
  for (const s of TAX_SCENARIOS) {
    it(s.name, () => {
      const d = determineTax(launch, input(s.country, s.serviceClass, { customerType: s.customerType, vatIdValid: s.vatIdValid }));
      if ('reviewRequired' in s.expect) {
        expect(d.status).toBe('review_required');
      } else {
        expect(d).toMatchObject({ status: 'decided', category: s.expect.category, rate: s.expect.rate, wordingKeys: s.expect.wordingKeys });
      }
    });
  }
});

describe('tax engine', () => {
  it('never defaults: unknown country, consumer, unknown class and no rule set go to review', () => {
    expect(determineTax(launch, input('HR', 'saas_subscription', { customerType: 'consumer' })).status).toBe('review_required');
    expect(determineTax(launch, input('HR', 'gold_bars')).status).toBe('review_required');
    expect(determineTax(undefined, input('HR', 'saas_subscription'))).toMatchObject({ reasons: ['no_rule_set'] });
  });

  it('keeps the evidence and the rule used', () => {
    const d = determineTax(launch, input('SI', 'telecom_resale', { vatIdValid: true }));
    expect(d).toMatchObject({ status: 'decided', ruleId: 'EU-B2B-REVERSE-CHARGE', ruleSetVersion: 1, evidence: { buyer: { country: 'SI', vatIdValid: true } } });
  });

  it('prefers a country rule over a group rule and a class rule over a catch-all', () => {
    const set: TaxRuleSet = {
      version: 2,
      validFrom: '2027-01-01',
      rules: [
        ...LAUNCH_RULES,
        { id: 'RS-TELECOM', region: 'RS', customerType: 'business', serviceClasses: ['telecom_resale'], category: 'S', rate: '25', wordingKeys: [], rationale: 'test', legalBasis: 'test' },
      ],
    };
    expect(determineTax(set, input('RS', 'telecom_resale'))).toMatchObject({ ruleId: 'RS-TELECOM' });
    expect(determineTax(set, input('RS', 'saas_subscription'))).toMatchObject({ ruleId: 'NON-EU-B2B-OUTSIDE-SCOPE' });
  });

  it('reports two equally specific rules as a conflict', () => {
    const set: TaxRuleSet = { version: 3, validFrom: '2027-01-01', rules: [...LAUNCH_RULES, { ...LAUNCH_RULES[0]!, id: 'HR-DUP' }] };
    expect(determineTax(set, input('HR', 'consulting'))).toMatchObject({ status: 'review_required', reasons: ['conflicting_rules'] });
  });

  it('picks the rule set in force on the tax point date', () => {
    const sets = [launch, { ...launch, version: 2, validFrom: '2027-07-01' }];
    expect(ruleSetOn(sets, '2027-06-30')?.version).toBe(1);
    expect(ruleSetOn(sets, '2027-07-01')?.version).toBe(2);
    expect(ruleSetOn(sets, '2025-12-31')).toBeUndefined();
  });

  it('validates rule sets before they can be proposed', () => {
    expect(validateRuleSet(LAUNCH_RULES)).toEqual([]);
    expect(validateRuleSet([{ ...LAUNCH_RULES[1]!, rate: '25' }])).toContain('Rule EU-B2B-REVERSE-CHARGE: category AE must have rate 0');
  });

  it('has Croatian and English text for every legal wording the launch rules use', () => {
    for (const key of LAUNCH_RULES.flatMap((r) => r.wordingKeys)) {
      expect(legalText(key, 'hr')).toBeTruthy();
      expect(legalText(key, 'en')).toBeTruthy();
    }
  });
});

describe('document totals', () => {
  it('computes VAT per rate on the summed net amounts and reconciles', () => {
    const t = computeTotals(
      [
        { net: Money.of('0.33', 'EUR'), category: 'S', rate: '25', exemptionCode: null },
        { net: Money.of('0.33', 'EUR'), category: 'S', rate: '25', exemptionCode: null },
        { net: Money.of('0.33', 'EUR'), category: 'S', rate: '25', exemptionCode: null },
        { net: Money.of('100.00', 'EUR'), category: 'AE', rate: '0', exemptionCode: 'VATEX-EU-AE' },
      ],
      'EUR',
    );
    // 0.99 x 25 % = 0.2475 -> 0.25 (per-line rounding would give 3 x 0.08 = 0.24)
    expect(t.breakdown.map((b) => [b.category, b.taxableAmount.toFixed(), b.taxAmount.toFixed()])).toEqual([
      ['AE', '100.00', '0.00'],
      ['S', '0.99', '0.25'],
    ]);
    expect(t.lineNetTotal.toFixed()).toBe('100.99');
    expect(t.grandTotal.toFixed()).toBe('101.24');
  });
});
