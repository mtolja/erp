import { describe, expect, it } from 'vitest';
import { fiscalizationOf, isFinal, nextCheckDelayMs, stateForMerStatus } from './mer-status.js';

describe('MER status mapping', () => {
  it('maps MER document statuses to our states', () => {
    expect([20, 30, 40, 50, 70].map(stateForMerStatus)).toEqual(['sent', 'sent', 'delivered', 'failed', 'ereporting']);
  });

  it('reads sender fiscalization from the newest message', () => {
    expect(fiscalizationOf([])).toBeNull();
    expect(fiscalizationOf([{ electronicID: 1, messages: [{ status: 2, messageType: 0 }] }])).toEqual({ status: 'waiting', error: null });
    expect(fiscalizationOf([{ electronicID: 1, messages: [{ status: 1, messageType: 0, errorCode: 'S005', errorCodeDescription: 'Invalid OIB' }] }])).toEqual({ status: 'unsuccessful', error: 'S005 Invalid OIB' });
    // Messages of other types (e.g. payment) are not sender fiscalization.
    expect(fiscalizationOf([{ electronicID: 1, messages: [{ status: 0, messageType: 3 }] }])).toBeNull();
  });

  it('keeps checking until delivered and fiscalized, or failed', () => {
    expect(isFinal('sent', 'successful')).toBe(false);
    expect(isFinal('delivered', 'waiting')).toBe(false);
    expect(isFinal('delivered', null)).toBe(false);
    expect(isFinal('delivered', 'successful')).toBe(true);
    expect(isFinal('failed', null)).toBe(true);
  });

  it('backs off from 2 minutes to every 3 hours', () => {
    expect(nextCheckDelayMs(0)).toBe(2 * 60_000);
    expect(nextCheckDelayMs(4)).toBe(60 * 60_000);
    expect(nextCheckDelayMs(50)).toBe(180 * 60_000);
  });
});
