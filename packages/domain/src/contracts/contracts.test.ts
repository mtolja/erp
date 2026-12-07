import { describe, expect, it } from 'vitest';
import { oneTimeAmounts, priceForPeriod, recurringCharges, type RecurringLineInput } from './charges.js';
import { allocateInvoiceDiscount, discountsInPeriod, type InvoiceDiscount } from './discounts.js';
import { daysIn, monthPeriod, overlap, periodStartingIn } from './periods.js';

describe('billing periods', () => {
  it('gives calendar months, including February in a leap year', () => {
    expect(monthPeriod('2026-11')).toEqual({ start: '2026-11-01', end: '2026-11-30' });
    expect(monthPeriod('2028-02')).toEqual({ start: '2028-02-01', end: '2028-02-29' });
    expect(monthPeriod('2026-12')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });

  it('starts a monthly period every month from the contract start', () => {
    expect(periodStartingIn('2026-03-15', 'month', '2026-02')).toBeUndefined();
    expect(periodStartingIn('2026-03-15', 'month', '2026-03')).toEqual({ start: '2026-03-01', end: '2026-03-31' });
  });

  it('counts quarters and years from the contract start month', () => {
    expect(periodStartingIn('2026-03-15', 'quarter', '2026-03')).toEqual({ start: '2026-03-01', end: '2026-05-31' });
    expect(periodStartingIn('2026-03-15', 'quarter', '2026-04')).toBeUndefined();
    expect(periodStartingIn('2026-03-15', 'quarter', '2026-06')).toEqual({ start: '2026-06-01', end: '2026-08-31' });
    expect(periodStartingIn('2026-11-01', 'year', '2026-11')).toEqual({ start: '2026-11-01', end: '2027-10-31' });
    expect(periodStartingIn('2026-11-01', 'year', '2027-11')).toEqual({ start: '2027-11-01', end: '2028-10-31' });
  });

  it('starts no period after the contract has ended', () => {
    expect(periodStartingIn('2026-11-01', 'month', '2027-06', '2027-06-15')).toEqual({ start: '2027-06-01', end: '2027-06-30' });
    expect(periodStartingIn('2026-11-01', 'month', '2027-07', '2027-06-30')).toBeUndefined();
  });

  it('counts days and overlaps inclusively', () => {
    expect(daysIn({ start: '2026-11-01', end: '2026-11-30' })).toBe(30);
    expect(overlap({ start: '2026-11-01', end: '2026-11-30' }, '2026-11-16', null)).toEqual({ start: '2026-11-16', end: '2026-11-30' });
    expect(overlap({ start: '2026-11-01', end: '2026-11-30' }, '2026-12-01', null)).toBeUndefined();
    expect(overlap({ start: '2026-11-01', end: '2026-11-30' }, '2026-01-01', '2026-10-31')).toBeUndefined();
  });
});

describe('recurring charges', () => {
  const nov = monthPeriod('2026-11');
  const line = (over: Partial<RecurringLineInput>): RecurringLineInput => ({ lineId: 'l1', itemId: 'i1', quantity: '10', unitPrice: '25.00', discountPercent: null, startDate: '2026-01-01', endDate: null, ...over });

  it('charges a full month', () => {
    const [c] = recurringCharges([line({})], nov, 'daily', 'EUR');
    expect(c).toMatchObject({ fraction: '1', grossAmount: '250.00', discountAmount: '0.00', netAmount: '250.00', explanation: '10 × 25', servicePeriod: nov });
  });

  it('prorates a line that starts mid-month by days', () => {
    const [c] = recurringCharges([line({ startDate: '2026-11-16' })], nov, 'daily', 'EUR');
    expect(c).toMatchObject({ fraction: '0.5', grossAmount: '125.00', netAmount: '125.00', servicePeriod: { start: '2026-11-16', end: '2026-11-30' } });
    expect(c!.explanation).toBe('10 × 25 × 15/30 days');
  });

  it('rounds a prorated amount half up to cents', () => {
    // 1 × 100 × 10/31 = 32.258… → 32.26
    const [c] = recurringCharges([line({ quantity: '1', unitPrice: '100', startDate: '2026-12-22' })], monthPeriod('2026-12'), 'daily', 'EUR');
    expect(c!.grossAmount).toBe('32.26');
  });

  it('charges the full period when proration is off', () => {
    const [c] = recurringCharges([line({ startDate: '2026-11-30' })], nov, 'none', 'EUR');
    expect(c).toMatchObject({ fraction: '1', grossAmount: '250.00' });
  });

  it('applies a line discount so gross − discount = net', () => {
    const [c] = recurringCharges([line({ discountPercent: '30', unitPrice: '24.99' })], nov, 'daily', 'EUR');
    expect(c).toMatchObject({ grossAmount: '249.90', discountAmount: '74.97', netAmount: '174.93' });
    expect(c!.explanation).toBe('10 × 24.99 − 30 %');
  });

  it('skips lines not active in the period', () => {
    expect(recurringCharges([line({ endDate: '2026-10-31' }), line({ startDate: '2026-12-01' })], nov, 'daily', 'EUR')).toEqual([]);
  });

  it('converts a monthly catalogue price to a quarter or a year', () => {
    expect(priceForPeriod('25.00', 1, 3)).toBe('75');
    expect(priceForPeriod('1200', 12, 1)).toBe('100');
    expect(priceForPeriod('25.00', 1, 1)).toBe('25');
  });
});

describe('invoice-level discounts', () => {
  const loyalty: InvoiceDiscount = { id: 'd1', kind: 'fixed', value: '300.00', appliesTo: 'services', validFrom: '2026-01-01', validTo: '2026-12-31', label: 'Loyalty discount' };

  it('keeps only discounts valid in the period', () => {
    expect(discountsInPeriod([loyalty], monthPeriod('2026-11'))).toHaveLength(1);
    expect(discountsInPeriod([loyalty], monthPeriod('2027-01'))).toHaveLength(0);
  });

  it('spreads a fixed discount over lines pro rata, adding up exactly', () => {
    const a = allocateInvoiceDiscount(loyalty, ['450.00', '120.00', '30.00'], 'EUR');
    expect(a).toEqual({ discountId: 'd1', total: '300.00', capped: false, perLine: ['225.00', '60.00', '15.00'] });
    const odd = allocateInvoiceDiscount({ ...loyalty, value: '100.00' }, ['1.00', '1.00', '1.00'], 'EUR');
    expect(odd.capped).toBe(true);
    expect(odd.perLine).toEqual(['1.00', '1.00', '1.00']);
  });

  it('computes a percentage discount on the invoice net', () => {
    const a = allocateInvoiceDiscount({ ...loyalty, kind: 'percent', value: '5' }, ['100.00', '33.33'], 'EUR');
    expect(a.total).toBe('6.67');
    expect(a.perLine.reduce((s, x) => s + Number(x) * 100, 0)).toBe(667);
  });
});

describe('one-time charges', () => {
  it('multiplies quantity by price and applies the discount', () => {
    expect(oneTimeAmounts('2', '1500.00', '10', 'EUR')).toEqual({ gross: '3000.00', discount: '300.00', net: '2700.00', explanation: '2 × 1500 − 10 %' });
  });
});
