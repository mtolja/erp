import { describe, expect, it } from 'vitest';
import { checkTaxIdentity, customerDefaults, formatIban, isPlausibleEuVatId, isValidIban, isValidOib } from './index.js';

describe('OIB', () => {
  it('accepts valid check digits and rejects wrong ones', () => {
    // 69435151530 is the Croatian Tax Administration's published example OIB.
    expect(isValidOib('69435151530')).toBe(true);
    expect(isValidOib('69435151531')).toBe(false);
    expect(isValidOib('1234567890')).toBe(false);
  });
});

describe('IBAN', () => {
  it('validates the checksum and the country length', () => {
    expect(isValidIban('HR1210010051863000160')).toBe(true);
    expect(isValidIban('HR12 1001 0051 8630 0016 0')).toBe(true);
    expect(isValidIban('HR1210010051863000161')).toBe(false);
    expect(isValidIban('HR121001005186300016')).toBe(false);
    expect(isValidIban('DE89370400440532013000')).toBe(true);
  });
  it('formats in groups of four', () => {
    expect(formatIban('hr1210010051863000160')).toBe('HR12 1001 0051 8630 0016 0');
  });
});

describe('VAT IDs', () => {
  it('checks the shape for Slovenia', () => {
    expect(isPlausibleEuVatId('SI 1234 5678', 'SI')).toBe(true);
    expect(isPlausibleEuVatId('SI1234567', 'SI')).toBe(false);
    expect(isPlausibleEuVatId('HR12345678', 'SI')).toBe(false);
  });
});

describe('tax identity per country', () => {
  it('requires a valid OIB in Croatia', () => {
    expect(checkTaxIdentity({ country: 'HR', oib: '69435151530' })).toEqual([]);
    expect(checkTaxIdentity({ country: 'HR', oib: '69435151531' })[0]?.field).toBe('oib');
    expect(checkTaxIdentity({ country: 'HR', oib: '69435151530', vatId: 'HR11111111111' })[0]?.field).toBe('vatId');
  });
  it('requires a VAT ID elsewhere in the EU and a tax number outside it', () => {
    expect(checkTaxIdentity({ country: 'SI' })[0]?.field).toBe('vatId');
    expect(checkTaxIdentity({ country: 'RS' })[0]?.field).toBe('taxId');
    expect(checkTaxIdentity({ country: 'RS', taxId: '100000001' })).toEqual([]);
  });
});

describe('customer defaults', () => {
  it('follows the spec defaults', () => {
    expect(customerDefaults('HR')).toEqual({ language: 'hr', deliveryRoute: 'mer', splitProfile: 'combined' });
    expect(customerDefaults('SI')).toEqual({ language: 'en', deliveryRoute: 'email', splitProfile: 'combined' });
    expect(customerDefaults('RS')).toEqual({ language: 'en', deliveryRoute: 'email', splitProfile: 'wht_split' });
  });
});
