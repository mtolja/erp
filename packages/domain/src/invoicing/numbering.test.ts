import { describe, expect, it } from 'vitest';
import { checkNumberingConfig, DEFAULT_NUMBERING, formatInvoiceNumber, formatPaymentReference, isValidHr00Reference } from './numbering.js';

describe('invoice numbers and payment references', () => {
  it('reproduces today’s format: 2-1-1 and HR00 26-11-2', () => {
    expect(formatInvoiceNumber(DEFAULT_NUMBERING, { seq: 2, invoiceDate: '2026-11-30' })).toBe('2-1-1');
    expect(formatPaymentReference(DEFAULT_NUMBERING, { seq: 2, invoiceDate: '2026-11-30' })).toBe('26-11-2');
  });

  it('accepts the default configuration and a changed premises or year prefix', () => {
    expect(checkNumberingConfig(DEFAULT_NUMBERING)).toEqual([]);
    expect(checkNumberingConfig({ ...DEFAULT_NUMBERING, numberFormat: '{seq}-{premises}-{device}/{yyyy}', premises: 'ZG1' })).toEqual([]);
  });

  it('refuses formats that break the Croatian structure or HR00', () => {
    expect(checkNumberingConfig({ ...DEFAULT_NUMBERING, numberFormat: 'INV-{seq}' })).toEqual([
      'The number format must contain {premises} (Croatian number structure: number-premises-device)',
      'The number format must contain {device} (Croatian number structure: number-premises-device)',
    ]);
    expect(checkNumberingConfig({ ...DEFAULT_NUMBERING, referenceFormat: '{yy}-{mm}' })).toContain('The reference format must contain {seq} so each invoice gets its own reference');
    expect(checkNumberingConfig({ ...DEFAULT_NUMBERING, referenceFormat: '{yyyy}-{mm}-{yy}-{seq}' })[0]).toContain('would not be a valid HR00 reference');
    expect(checkNumberingConfig({ ...DEFAULT_NUMBERING, numberFormat: '{seq}-{premises}-{device}-{x}' })).toContain('Unknown token {x} in the number format');
  });

  it('validates HR00 references', () => {
    expect(isValidHr00Reference('26-11-2')).toBe(true);
    expect(isValidHr00Reference('26-11-2-1')).toBe(false);
    expect(isValidHr00Reference('26A-11')).toBe(false);
  });
});
