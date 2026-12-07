import { describe, expect, it } from 'vitest';
import { checkSupplierInvoice, rejectionReportDue, type SupplierInvoiceFacts } from '../index.js';

const ok: SupplierInvoiceFacts = {
  supplierKnown: true,
  supplierCountry: 'HR',
  supplierOib: '12345678903',
  number: '5521-1-1',
  issueDate: '2026-12-01',
  dueDate: '2026-12-31',
  currency: 'EUR',
  netTotal: '3000.00',
  vatTotal: '750.00',
  total: '3750.00',
  breakdown: [{ taxableAmount: '3000.00', taxAmount: '750.00' }],
  lineNets: ['2000.00', '1000.00'],
  iban: 'HR3523400091100123450',
  approvedIbans: ['HR35 2340 0091 1001 2345 0'],
  taxTreatment: 'domestic_vat',
  costCenter: 'OPS',
};

describe('checkSupplierInvoice', () => {
  it('passes a complete, consistent invoice paid to the approved IBAN', () => {
    expect(checkSupplierInvoice(ok)).toEqual([]);
  });

  it('blocks wrong arithmetic and missing data', () => {
    const codes = checkSupplierInvoice({ ...ok, total: '3700.00', costCenter: null, dueDate: '2026-11-01' }).map((c) => c.code);
    expect(codes).toEqual(['missing_field', 'due_before_issue', 'arithmetic']);
  });

  it('holds an invoice whose IBAN differs from the approved bank details (C5)', () => {
    const c = checkSupplierInvoice({ ...ok, iban: 'HR1723600001101234565' });
    expect(c).toEqual([expect.objectContaining({ code: 'iban_unverified', severity: 'hold' })]);
    expect(checkSupplierInvoice({ ...ok, iban: 'HR00 1234' })[0]!.code).toBe('invalid_iban');
  });

  it('only warns when lines and net total differ', () => {
    expect(checkSupplierInvoice({ ...ok, lineNets: ['2500.00'] })).toEqual([expect.objectContaining({ code: 'lines_differ', severity: 'warn' })]);
  });
});

describe('rejectionReportDue', () => {
  it('is the 20th of the month after receipt', () => {
    expect(rejectionReportDue('2026-12-04')).toBe('2027-01-20');
    expect(rejectionReportDue('2026-11-30')).toBe('2026-12-20');
  });
});
