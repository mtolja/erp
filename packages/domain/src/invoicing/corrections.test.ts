import { describe, expect, it } from 'vitest';
import { CorrectionError, planCorrection, remainingCorrectable, type CorrectableLine } from './corrections.js';

const zero = { quantity: '0', netAmount: '0', invoiceDiscount: '0', taxableAmount: '0' };
const seats: CorrectableLine = { lineId: 'L1', quantity: '10', netAmount: '250.00', invoiceDiscount: '25.00', taxableAmount: '225.00', vatCategory: 'S', vatRate: '25', exemptionCode: null, corrected: zero };
const support: CorrectableLine = { lineId: 'L2', quantity: '1', netAmount: '99.99', invoiceDiscount: '0.00', taxableAmount: '99.99', vatCategory: 'S', vatRate: '25', exemptionCode: null, corrected: zero };

describe('storno', () => {
  it('a full storno mirrors the original exactly, tax included', () => {
    const plan = planCorrection([seats, support], { kind: 'storno', scope: 'full' }, 'EUR');
    expect(plan.lines).toEqual([
      { lineId: 'L1', quantity: '-10.000000', netAmount: '-250.00', invoiceDiscount: '-25.00', taxableAmount: '-225.00' },
      { lineId: 'L2', quantity: '-1.000000', netAmount: '-99.99', invoiceDiscount: '0.00', taxableAmount: '-99.99' },
    ]);
    // Original: 324.99 taxable, VAT 81.25 (324.99 × 25 % = 81.2475 → 81.25)
    expect(plan.totals.lineNetTotal.toFixed()).toBe('-324.99');
    expect(plan.totals.taxTotal.toFixed()).toBe('-81.25');
    expect(plan.totals.grandTotal.toFixed()).toBe('-406.24');
  });

  it('a partial storno reverses a share; the last share takes exactly what is left', () => {
    const first = planCorrection([seats], { kind: 'storno', scope: 'partial', lines: [{ lineId: 'L1', quantity: '3' }] }, 'EUR');
    expect(first.lines[0]).toEqual({ lineId: 'L1', quantity: '-3.000000', netAmount: '-75.00', invoiceDiscount: '-7.50', taxableAmount: '-67.50' });
    const after = { ...seats, corrected: first.lines[0]! };
    expect(remainingCorrectable([after])).toEqual([{ lineId: 'L1', quantity: '7', taxableAmount: '157.50' }]);
    const rest = planCorrection([after], { kind: 'storno', scope: 'full' }, 'EUR');
    expect(rest.lines[0]).toMatchObject({ quantity: '-7.000000', taxableAmount: '-157.50' });
  });

  it('blocks reversing more than is left, and a second full storno', () => {
    expect(() => planCorrection([seats], { kind: 'storno', scope: 'partial', lines: [{ lineId: 'L1', quantity: '11' }] }, 'EUR')).toThrow(/Only 10/);
    const done = planCorrection([support], { kind: 'storno', scope: 'full' }, 'EUR').lines[0]!;
    expect(() => planCorrection([{ ...support, corrected: done }], { kind: 'storno', scope: 'full' }, 'EUR')).toThrow(CorrectionError);
  });

  it('refuses unknown or repeated lines and non-positive quantities', () => {
    expect(() => planCorrection([seats], { kind: 'storno', scope: 'partial', lines: [{ lineId: 'X', quantity: '1' }] }, 'EUR')).toThrow(/not on this invoice/);
    expect(() => planCorrection([seats], { kind: 'storno', scope: 'partial', lines: [{ lineId: 'L1', quantity: '1' }, { lineId: 'L1', quantity: '1' }] }, 'EUR')).toThrow(/twice/);
    expect(() => planCorrection([seats], { kind: 'storno', scope: 'partial', lines: [{ lineId: 'L1', quantity: '0' }] }, 'EUR')).toThrow(/more than zero/);
  });
});

describe('credit note', () => {
  it('credits a taxable amount with VAT on top, as quantity -1', () => {
    const plan = planCorrection([seats], { kind: 'credit_note', lines: [{ lineId: 'L1', amount: '50.00' }] }, 'EUR');
    expect(plan.lines).toEqual([{ lineId: 'L1', quantity: '-1.000000', netAmount: '-50.00', invoiceDiscount: '0.00', taxableAmount: '-50.00' }]);
    expect(plan.totals.grandTotal.toFixed()).toBe('-62.50');
  });

  it('cannot credit more than the taxable amount left after earlier corrections', () => {
    const storno = planCorrection([seats], { kind: 'storno', scope: 'partial', lines: [{ lineId: 'L1', quantity: '9' }] }, 'EUR').lines[0]!;
    expect(() => planCorrection([{ ...seats, corrected: storno }], { kind: 'credit_note', lines: [{ lineId: 'L1', amount: '30.00' }] }, 'EUR')).toThrow(/only 22.50 left/);
    expect(() => planCorrection([seats], { kind: 'credit_note', lines: [{ lineId: 'L1', amount: '1.005' }] }, 'EUR')).toThrow(/2 decimals/);
  });
});
