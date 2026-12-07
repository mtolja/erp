import { describe, expect, it } from 'vitest';
import { aggregateSnapshots, aggregationFits, rateUsage, RatingRuleError, sumQuantities, zagrebDateOf, type RatingRule } from '../index.js';

const flat: RatingRule = { unitPrice: '0.02', tiers: null, tierMode: 'graduated', includedQuantity: '0', discountPercent: null, minimumCharge: null, quantityRounding: 'none' };

describe('rateUsage', () => {
  it('prices a flat meter after the allowance', () => {
    const r = rateUsage('1500', { ...flat, includedQuantity: '1000' });
    expect(r).toMatchObject({ included: '1000', billable: '500', net: '10.00' });
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]!.explanation).toBe('1500 measured; 1000 of 1000 included in the plan; 500 × 0.02');
  });

  it('bills nothing while usage stays within the allowance', () => {
    expect(rateUsage('800', { ...flat, includedQuantity: '1000' })).toMatchObject({ included: '800', billable: '0', steps: [], net: '0.00' });
  });

  it('prices graduated tiers band by band, one step per band', () => {
    const r = rateUsage('2500', { ...flat, tiers: [{ upTo: '1000', unitPrice: '0.03' }, { upTo: '2000', unitPrice: '0.02' }, { upTo: null, unitPrice: '0.01' }] });
    expect(r.steps.map((s) => [s.from, s.to, s.quantity, s.net])).toEqual([
      ['1', '1000', '1000', '30.00'],
      ['1001', '2000', '1000', '20.00'],
      ['2001', '2500', '500', '5.00'],
    ]);
    expect(r.net).toBe('55.00');
    expect(r.steps[2]!.explanation).toBe('tier 3 (above 2000): 500 × 0.01');
  });

  it('prices the whole quantity at one tier in volume mode', () => {
    const r = rateUsage('2500', { ...flat, tierMode: 'volume', tiers: [{ upTo: '1000', unitPrice: '0.03' }, { upTo: '2000', unitPrice: '0.02' }, { upTo: null, unitPrice: '0.01' }] });
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]).toMatchObject({ quantity: '2500', unitPrice: '0.01', net: '25.00' });
  });

  it('rounds started units up, applies the discount, then tops up to the minimum', () => {
    const r = rateUsage('10.2', { ...flat, unitPrice: '1', quantityRounding: 'up', discountPercent: '10', minimumCharge: '20' });
    expect(r.rounded).toBe('11');
    expect(r.steps.map((s) => [s.kind, s.gross, s.discount, s.net])).toEqual([
      ['usage', '11.00', '1.10', '9.90'],
      ['minimum_top_up', '10.10', '0.00', '10.10'],
    ]);
    expect(r.net).toBe('20.00');
  });

  it('does not charge a minimum when the meter had no usage at all', () => {
    expect(rateUsage('0', { ...flat, minimumCharge: '20' }).steps).toEqual([]);
  });

  it('prices a net negative period (reversal larger than usage) at the first tier', () => {
    const r = rateUsage('-100', { ...flat, tiers: [{ upTo: '1000', unitPrice: '0.03' }, { upTo: null, unitPrice: '0.01' }] });
    expect(r.steps[0]).toMatchObject({ quantity: '-100', net: '-3.00' });
  });

  it('rejects tiers that do not ascend or do not end open', () => {
    expect(() => rateUsage('1', { ...flat, tiers: [{ upTo: '100', unitPrice: '1' }, { upTo: '50', unitPrice: '1' }, { upTo: null, unitPrice: '1' }] })).toThrow(RatingRuleError);
    expect(() => rateUsage('1', { ...flat, tiers: [{ upTo: '100', unitPrice: '1' }] })).toThrow(/open-ended/);
  });
});

describe('aggregation', () => {
  const points = [
    { day: '2026-10-20', at: '2026-10-20T10:00:00Z', quantity: '10' },
    { day: '2026-11-11', at: '2026-11-11T08:00:00Z', quantity: '40' },
    { day: '2026-11-11', at: '2026-11-11T09:00:00Z', quantity: '25' },
    { day: '2026-11-21', at: '2026-11-21T09:00:00Z', quantity: '20' },
  ];

  it('takes the peak, including values replaced later the same day', () => {
    expect(aggregateSnapshots(points, 'max', '2026-11-01', '2026-11-30')).toBe('40');
  });

  it('takes the value in force on the last day', () => {
    expect(aggregateSnapshots(points, 'last', '2026-11-01', '2026-11-30')).toBe('20');
  });

  it('averages the value in force at the end of each day', () => {
    // 10 days × 10, 10 days × 25, 10 days × 20 = 550 / 30
    expect(aggregateSnapshots(points, 'daily_average', '2026-11-01', '2026-11-30')).toBe('18.333333');
  });

  it('sums events and fits aggregations to meter modes', () => {
    expect(sumQuantities(['1', '2.5', '-0.5'])).toBe('3');
    expect(aggregationFits('event', 'sum')).toBe(true);
    expect(aggregationFits('event', 'max')).toBe(false);
    expect(aggregationFits('snapshot', 'sum')).toBe(false);
  });

  it('dates usage by the Zagreb calendar day', () => {
    expect(zagrebDateOf('2026-11-30T23:30:00Z')).toBe('2026-12-01');
    expect(zagrebDateOf('2026-07-31T21:59:00Z')).toBe('2026-07-31');
  });
});
