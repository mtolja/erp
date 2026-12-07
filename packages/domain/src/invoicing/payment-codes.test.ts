import { describe, expect, it } from 'vitest';
import { epcPayload, hub3Payload, paymentCodeKind, type PaymentCodeInput } from './payment-codes.js';

const input: PaymentCodeInput = {
  currency: 'EUR',
  amount: '1234.50',
  payer: { name: 'Kupac d.o.o.', street: 'Ilica 10', city: '10000 Zagreb' },
  payee: { name: 'Demo d.o.o.', street: 'Radnička cesta 1', city: '10000 Zagreb', iban: 'HR35 2340 0091 1001 2345 0', bic: 'PBZGHR2X' },
  referenceModel: 'HR00',
  reference: '26-11-2',
  description: 'Račun 2-1-1',
};

describe('payment codes', () => {
  it('chooses HUB3 for Croatian payers and EPC QR for others, only in euro', () => {
    expect(paymentCodeKind('HR', 'EUR')).toBe('hub3');
    expect(paymentCodeKind('RS', 'EUR')).toBe('epc');
    expect(paymentCodeKind('RS', 'USD')).toBeNull();
  });

  it('builds the 14-field HUB3 text with cents padded to 15 digits', () => {
    expect(hub3Payload(input).split('\n')).toEqual([
      'HRVHUB30', 'EUR', '000000000123450', 'Kupac d.o.o.', 'Ilica 10', '10000 Zagreb', 'Demo d.o.o.', 'Radnička cesta 1', '10000 Zagreb',
      'HR3523400091100123450', 'HR00', '26-11-2', 'COST', 'Račun 2-1-1', '',
    ]);
  });

  it('cleans disallowed characters and cuts fields to their character limits', () => {
    const p = hub3Payload({ ...input, payer: { ...input.payer, name: 'Žuta & Plava kuća – vrlo dugačak naziv tvrtke d.o.o.' } }).split('\n');
    expect(p[3]).toBe('Žuta Plava kuća vrlo dugačak n');
    expect([...p[3]!].length).toBeLessThanOrEqual(30);
  });

  it('builds EPC QR text with the reference in the remittance line', () => {
    expect(epcPayload(input).split('\n')).toEqual(['BCD', '002', '1', 'SCT', 'PBZGHR2X', 'Demo d.o.o.', 'HR3523400091100123450', 'EUR1234.50', '', '', 'HR00 26-11-2 Račun 2-1-1']);
  });

  it('refuses negative amounts', () => {
    expect(() => hub3Payload({ ...input, amount: '-1.00' })).toThrow(/negative/);
  });
});
