import { describe, expect, it } from 'vitest';
import { agingBucket, daysPastDue, normalizeReference } from './receivables.js';

describe('aging', () => {
  it('is not overdue on the due date itself', () => {
    expect(daysPastDue('2026-11-15', '2026-11-15')).toBe(0);
    expect(agingBucket('2026-11-15', '2026-11-15')).toBe('not_due');
  });
  it('puts days past due in the spec buckets', () => {
    expect(agingBucket('2026-11-15', '2026-11-16')).toBe('d1_30');
    expect(agingBucket('2026-11-15', '2026-12-15')).toBe('d1_30');
    expect(agingBucket('2026-11-15', '2026-12-16')).toBe('d31_60');
    expect(agingBucket('2026-09-01', '2026-11-30')).toBe('d61_90');
    expect(agingBucket('2026-01-31', '2026-12-07')).toBe('over_90');
  });
  it('counts across DST changes in whole days', () => {
    expect(daysPastDue('2026-10-20', '2026-10-30')).toBe(10);
  });
});

describe('payment references', () => {
  it('match regardless of spaces and case', () => {
    expect(normalizeReference('HR00 26-11-2')).toBe(normalizeReference('hr0026-11-2'));
    expect(normalizeReference(null)).toBe('');
  });
});
