import { dec, roundTo, type Decimal } from '../money/index.js';

/**
 * Usage rating (spec §4.2 hybrid plans, §4.3). Pure: quantities in, priced steps out.
 *
 * Order of operations, also printed on the invoice so a customer can follow it:
 *   1. round the period quantity (whole units up, if the rule says so);
 *   2. take off the included allowance;
 *   3. price what is left: flat, or by tiers counted on the billable quantity;
 *   4. apply the line discount to each step;
 *   5. if the result is below the minimum charge, add a top-up step.
 *
 * Every step becomes its own invoice line, so quantity × unit price always equals the line
 * amount (required for e-invoices) and the tier calculation is visible line by line.
 */

/** graduated: each tier prices only its own band. volume: the tier the total falls in prices everything. */
export type TierMode = 'graduated' | 'volume';
export const TIER_MODES: readonly TierMode[] = ['graduated', 'volume'];

/** A tier covers billable units up to and including `upTo`; the last tier has `upTo: null` (no limit). */
export interface Tier {
  upTo: string | null;
  unitPrice: string;
}

export interface RatingRule {
  /** Flat price per unit; used when there are no tiers. */
  unitPrice: string;
  tiers: Tier[] | null;
  tierMode: TierMode;
  /** Units included in the plan for the period, free of charge. */
  includedQuantity: string;
  discountPercent: string | null;
  /** Lowest net amount for the period once the meter has any usage; null = none. */
  minimumCharge: string | null;
  /** 'up' = bill whole units (e.g. started minutes); 'none' = bill the exact quantity. */
  quantityRounding: 'none' | 'up';
}

export interface RatedStep {
  kind: 'usage' | 'minimum_top_up';
  /** Band of billable units this step covers (1-based, inclusive), for the explanation. */
  from: string | null;
  to: string | null;
  quantity: string;
  unitPrice: string;
  gross: string;
  discountPercent: string | null;
  discount: string;
  net: string;
  explanation: string;
}

export interface RatedUsage {
  measured: string;
  rounded: string;
  included: string;
  billable: string;
  steps: RatedStep[];
  net: string;
}

export class RatingRuleError extends Error {
  constructor(
    message: string,
    readonly code: 'tiers_unordered' | 'tiers_open_end' | 'negative_value',
  ) {
    super(message);
  }
}

/** Checks a rule before it is saved: tiers ascend and the last one is open-ended. */
export function checkRatingRule(rule: Pick<RatingRule, 'tiers' | 'unitPrice' | 'includedQuantity' | 'minimumCharge'>): void {
  for (const [name, v] of [['unit price', rule.unitPrice], ['included quantity', rule.includedQuantity], ['minimum charge', rule.minimumCharge]] as const) {
    if (v !== null && dec(v).isNegative()) throw new RatingRuleError(`The ${name} cannot be negative`, 'negative_value');
  }
  if (!rule.tiers || rule.tiers.length === 0) return;
  let previous: Decimal = dec('0');
  rule.tiers.forEach((t, i) => {
    if (dec(t.unitPrice).isNegative()) throw new RatingRuleError(`Tier ${i + 1} has a negative price`, 'negative_value');
    const last = i === rule.tiers!.length - 1;
    if (last !== (t.upTo === null)) throw new RatingRuleError('Only the last tier is open-ended (no upper limit), and it must be', 'tiers_open_end');
    if (t.upTo !== null) {
      if (!dec(t.upTo).greaterThan(previous)) throw new RatingRuleError(`Tier ${i + 1} must end above ${previous.toFixed()}`, 'tiers_unordered');
      previous = dec(t.upTo);
    }
  });
}

const amount = (v: Decimal): Decimal => roundTo(v, 2);

function step(kind: RatedStep['kind'], from: Decimal | null, to: Decimal | null, quantity: Decimal, unitPrice: string, discountPercent: string | null, explanation: string): RatedStep {
  const gross = amount(quantity.times(unitPrice));
  const discount = discountPercent ? amount(gross.times(discountPercent).dividedBy(100)) : dec('0');
  return {
    kind,
    from: from?.toFixed() ?? null,
    to: to?.toFixed() ?? null,
    quantity: quantity.toFixed(),
    unitPrice: dec(unitPrice).toFixed(),
    gross: gross.toFixed(2),
    discountPercent,
    discount: discount.toFixed(2),
    net: gross.minus(discount).toFixed(2),
    explanation,
  };
}

/** Rates the measured quantity of one meter item for one period. */
export function rateUsage(measuredQuantity: string, rule: RatingRule): RatedUsage {
  checkRatingRule(rule);
  const measured = dec(measuredQuantity);
  const rounded = rule.quantityRounding === 'up' ? measured.ceil() : measured;
  const included = minOf(rounded.isNegative() ? dec('0') : rounded, dec(rule.includedQuantity));
  const billable = rounded.minus(included);
  const steps: RatedStep[] = [];
  const allowanceNote = dec(rule.includedQuantity).isZero() ? '' : `; ${included.toFixed()} of ${dec(rule.includedQuantity).toFixed()} included in the plan`;

  if (!billable.isZero()) {
    const tiers = rule.tiers && rule.tiers.length > 0 ? rule.tiers : null;
    if (!tiers) {
      steps.push(step('usage', null, null, billable, rule.unitPrice, rule.discountPercent, `${rounded.toFixed()} measured${allowanceNote}; ${billable.toFixed()} × ${dec(rule.unitPrice).toFixed()}`));
    } else if (rule.tierMode === 'volume' || billable.isNegative()) {
      // A negative quantity (a reversal larger than the period's usage) is priced at the first tier: nothing to band.
      const tier = billable.isNegative() ? tiers[0]! : tiers.find((t) => t.upTo === null || billable.lessThanOrEqualTo(t.upTo))!;
      const index = tiers.indexOf(tier) + 1;
      steps.push(step('usage', null, null, billable, tier.unitPrice, rule.discountPercent, `${rounded.toFixed()} measured${allowanceNote}; volume tier ${index}: all ${billable.toFixed()} × ${dec(tier.unitPrice).toFixed()}`));
    } else {
      let lower = dec('0');
      for (const [i, tier] of tiers.entries()) {
        if (!billable.greaterThan(lower)) break;
        const upper = tier.upTo === null ? billable : minOf(billable, dec(tier.upTo));
        const quantity = upper.minus(lower);
        const band = tier.upTo === null ? `above ${lower.toFixed()}` : `${lower.plus(1).toFixed()}–${dec(tier.upTo).toFixed()}`;
        steps.push(step('usage', lower.plus(1), upper, quantity, tier.unitPrice, rule.discountPercent, `${i === 0 ? `${rounded.toFixed()} measured${allowanceNote}; ` : ''}tier ${i + 1} (${band}): ${quantity.toFixed()} × ${dec(tier.unitPrice).toFixed()}`));
        lower = upper;
      }
    }
  }

  let net = steps.reduce((s, x) => s.plus(x.net), dec('0'));
  if (rule.minimumCharge !== null && measured.greaterThan(0) && net.lessThan(rule.minimumCharge)) {
    const topUp = dec(rule.minimumCharge).minus(net);
    steps.push(step('minimum_top_up', null, null, dec('1'), topUp.toFixed(2), null, `minimum charge ${dec(rule.minimumCharge).toFixed(2)} for the period; usage came to ${net.toFixed(2)}`));
    net = dec(rule.minimumCharge);
  }

  return { measured: measured.toFixed(), rounded: rounded.toFixed(), included: included.toFixed(), billable: billable.toFixed(), steps, net: net.toFixed(2) };
}

function minOf(a: Decimal, b: Decimal): Decimal {
  return a.lessThan(b) ? a : b;
}
