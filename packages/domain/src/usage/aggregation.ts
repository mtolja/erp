import { dec, type Decimal } from '../money/index.js';

/**
 * How a meter turns its records into one quantity per billing period (spec §4.3).
 *   sum           event meters: requests, minutes, messages;
 *   max           snapshot meters billed on the peak: concurrent voice channels, seats;
 *   last          snapshot meters billed on the closing value;
 *   daily_average snapshot meters billed on the average: storage GB, averaged over the days of the period.
 */
export type Aggregation = 'sum' | 'max' | 'last' | 'daily_average';
export const AGGREGATIONS: readonly Aggregation[] = ['sum', 'max', 'last', 'daily_average'];

export type MeterMode = 'event' | 'snapshot';

/** Which aggregations make sense for which kind of meter. */
export function aggregationFits(mode: MeterMode, aggregation: Aggregation): boolean {
  return mode === 'event' ? aggregation === 'sum' : aggregation !== 'sum';
}

/** A snapshot: from this Zagreb day on, the quantity in force is `quantity` (until the next snapshot). */
export interface SnapshotPoint {
  day: string;
  /** Tie-break for several snapshots on one day: the latest one wins. */
  at: string;
  quantity: string;
}

/**
 * Quantity of a snapshot meter for the days `start`..`end` (inclusive, ISO dates).
 * `points` may include the last snapshot before the period: it sets the quantity on the first day.
 */
export function aggregateSnapshots(points: readonly SnapshotPoint[], aggregation: Exclude<Aggregation, 'sum'>, start: string, end: string): string {
  const sorted = [...points].sort((a, b) => (a.day === b.day ? a.at.localeCompare(b.at) : a.day.localeCompare(b.day)));
  const inForce = (day: string): Decimal => {
    let q = dec('0');
    for (const p of sorted) if (p.day <= day) q = dec(p.quantity);
    return q;
  };
  if (aggregation === 'last') return inForce(end).toFixed();
  const days = eachDay(start, end);
  if (aggregation === 'max') {
    // Every value seen in the period counts for the peak, even one replaced later the same day.
    const within = sorted.filter((p) => p.day >= start && p.day <= end).map((p) => dec(p.quantity));
    return [inForce(start), ...within].reduce((m, q) => (q.greaterThan(m) ? q : m)).toFixed();
  }
  const total = days.reduce((s, d) => s.plus(inForce(d)), dec('0'));
  return total.dividedBy(days.length).toDecimalPlaces(6).toFixed();
}

/** Adds up event quantities. */
export function sumQuantities(quantities: readonly string[]): string {
  return quantities.reduce((s, q) => s.plus(q), dec('0')).toFixed();
}

function eachDay(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${start}T00:00:00Z`); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

const zagrebDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The Zagreb calendar day of a UTC timestamp: usage is billed by the company's local month. */
export function zagrebDateOf(timestamp: string | Date): string {
  return zagrebDay.format(typeof timestamp === 'string' ? new Date(timestamp) : timestamp);
}
