import { describe, expect, it } from 'vitest';
import { checkClassification, isValidKpdCode } from './catalog.js';
import { dayBefore, isIsoDate, versionOn } from '../common/dates.js';

describe('KPD codes', () => {
  it('accepts six or more digits in KPD notation', () => {
    expect(isValidKpdCode('58.29.36')).toBe(true);
    expect(isValidKpdCode('61.20.01')).toBe(true);
    expect(isValidKpdCode('58.29.36.1')).toBe(true);
  });
  it('rejects malformed codes', () => {
    for (const bad of ['582936', '58.29', '58.29.3', 'AB.CD.EF', '58.29.36.123']) expect(isValidKpdCode(bad)).toBe(false);
  });
});

describe('classification rules', () => {
  it('requires usage to be a service', () => {
    expect(checkClassification({ chargeType: 'usage', serviceClass: 'telecom_resale', supplyType: 'resold_channel', whtType: 'licence' })).toEqual([
      { field: 'whtType', message: 'Usage is always a service for WHT (spec §4.3)' },
    ]);
  });
  it('keeps resold telecom separate from own services', () => {
    expect(checkClassification({ chargeType: 'usage', serviceClass: 'telecom_resale', supplyType: 'own_service', whtType: 'service' })[0]?.field).toBe('supplyType');
  });
  it('accepts a licence', () => {
    expect(checkClassification({ chargeType: 'recurring', serviceClass: 'saas_subscription', supplyType: 'own_service', whtType: 'licence' })).toEqual([]);
  });
});

describe('dates', () => {
  it('validates real calendar dates', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
  });
  it('computes the day before across months and leap years', () => {
    expect(dayBefore('2028-03-01')).toBe('2028-02-29');
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
  });
  it('picks the version valid on a date', () => {
    const v = [
      { validFrom: '2026-01-01', validTo: '2026-06-30', p: 'a' },
      { validFrom: '2026-07-01', validTo: null, p: 'b' },
    ];
    expect(versionOn(v, '2026-06-30')?.p).toBe('a');
    expect(versionOn(v, '2026-07-01')?.p).toBe('b');
    expect(versionOn(v, '2025-12-31')).toBeUndefined();
  });
});
