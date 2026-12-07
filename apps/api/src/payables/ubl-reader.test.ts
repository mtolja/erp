import { describe, expect, it } from 'vitest';
import { supplierUbl } from '../../test/helpers/ubl-sample.js';
import { readUbl, UblReadError } from './ubl-reader.js';

describe('readUbl', () => {
  it('reads a Croatian e-invoice: parties, totals, VAT, lines, IBAN', () => {
    const r = readUbl(supplierUbl());
    expect(r).toMatchObject({
      documentType: 'invoice',
      number: '5521-1-1',
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      currency: 'EUR',
      supplier: { name: 'Oblak Hosting d.o.o.', oib: '69435151530', vatId: 'HR69435151530', country: 'HR' },
      netTotal: '1000.00',
      vatTotal: '250.00',
      total: '1250.00',
      iban: 'HR1723600001101234565',
      poReference: 'SPO-2026-077',
    });
    expect(r.breakdown).toEqual([{ category: 'S', rate: '25.00', taxableAmount: '1000.00', taxAmount: '250.00' }]);
    expect(r.lines[0]).toMatchObject({ name: 'Cloud hosting, studeni', netAmount: '1000.00', vatCategory: 'S', kpd: '63.11.19' });
  });

  it('refuses a DOCTYPE (entity tricks) and non-UBL XML', () => {
    expect(() => readUbl('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><Invoice/>')).toThrow(UblReadError);
    expect(() => readUbl('<Order><ID>1</ID></Order>')).toThrow(/Neither/);
  });
});
