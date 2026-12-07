import { describe, expect, it } from 'vitest';
import { KNOWN_DATES, lastDay, monthlyDeadlines, nextPeriod, periodsBetween, previousPeriod } from './index.js';

describe('compliance calendar', () => {
  it('walks periods across a year end', () => {
    expect(nextPeriod('2026-12')).toBe('2027-01');
    expect(previousPeriod('2027-01')).toBe('2026-12');
    expect(periodsBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(lastDay('2028-02')).toBe('2028-02-29');
    expect(lastDay('2026-11')).toBe('2026-11-30');
  });

  it('puts the monthly deadlines in the following month, the legal ones on the 20th', () => {
    const d = monthlyDeadlines('2026-12');
    expect(d.map((x) => [x.key, x.due])).toEqual([
      ['bookkeeper_package', '2027-01-05'],
      ['month_close', '2027-01-15'],
      ['mer_reports', '2027-01-20'],
      ['vat_return', '2027-01-20'],
    ]);
    expect(d[2]!.titleHr).toContain('12/2026');
    expect(() => monthlyDeadlines('2026-13')).toThrow();
  });

  it('has unique keys for the known regulatory dates', () => {
    expect(new Set(KNOWN_DATES.map((k) => k.key)).size).toBe(KNOWN_DATES.length);
  });
});
