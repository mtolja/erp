import { describe, expect, it } from 'vitest';
import { Money, dec } from './index.js';

describe('dec', () => {
  it('rejects numbers and malformed strings', () => {
    // @ts-expect-error numbers are not accepted on purpose
    expect(() => dec(0.1)).toThrow(TypeError);
    expect(() => dec('1e3')).toThrow(RangeError);
    expect(() => dec('12,50')).toThrow(RangeError);
  });

  it('is exact where binary floating point is not', () => {
    expect(dec('0.1').plus(dec('0.2')).toFixed()).toBe('0.3');
  });
});

describe('Money', () => {
  it('rounds half up to the minor unit', () => {
    expect(Money.of('2.345', 'EUR').round().toFixed()).toBe('2.35');
    expect(Money.of('-2.345', 'EUR').round().toFixed()).toBe('-2.35');
    expect(Money.of('2.344', 'EUR').round().toFixed()).toBe('2.34');
  });

  it('refuses to mix currencies', () => {
    expect(() => Money.of('1', 'EUR').plus(Money.of('1', 'USD'))).toThrow(/mismatch/);
  });

  it('refuses unknown currencies', () => {
    expect(() => Money.of('1', 'XXX')).toThrow(/Unsupported/);
  });

  it('computes VAT on a large quantity exactly', () => {
    const net = Money.of('0.0123', 'EUR').times('1000000').round();
    expect(net.toFixed()).toBe('12300.00');
    expect(net.times('0.25').round().toFixed()).toBe('3075.00');
  });

  it('allocates so parts add up to the total', () => {
    const parts = Money.of('100', 'EUR').allocate(['1', '1', '1']);
    expect(parts.map((p) => p.toFixed())).toEqual(['33.34', '33.33', '33.33']);
    expect(Money.sum(parts, 'EUR').toFixed()).toBe('100.00');
  });

  it('allocates negative amounts (discounts)', () => {
    const parts = Money.of('-10', 'EUR').allocate(['30', '70', '0']);
    expect(parts.map((p) => p.toFixed())).toEqual(['-3.00', '-7.00', '0.00']);
  });

  it('allocates with uneven remainders deterministically', () => {
    const parts = Money.of('0.05', 'EUR').allocate(['1', '1', '1', '1', '1', '1']);
    expect(Money.sum(parts, 'EUR').toFixed()).toBe('0.05');
    expect(parts.map((p) => p.toFixed())).toEqual(['0.01', '0.01', '0.01', '0.01', '0.01', '0.00']);
  });

  it('serializes amounts as strings', () => {
    expect(JSON.stringify(Money.of('12.5', 'EUR'))).toBe('{"amount":"12.5","currency":"EUR"}');
  });
});
