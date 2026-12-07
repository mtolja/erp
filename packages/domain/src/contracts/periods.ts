import { addDays, assertIsoDate, type IsoDate } from '../common/dates.js';

/** How often a contract's recurring lines are invoiced. */
export const BILLING_FREQUENCIES = ['month', 'quarter', 'year'] as const;
export type BillingFrequency = (typeof BILLING_FREQUENCIES)[number];

export const MONTHS_PER_PERIOD: Record<BillingFrequency, number> = { month: 1, quarter: 3, year: 12 };

/** A billing month as 'YYYY-MM', the unit an invoice run works in. */
export type BillingMonth = string;

/** An inclusive date range, e.g. 2026-11-01 to 2026-11-30. */
export interface Period {
  start: IsoDate;
  end: IsoDate;
}

export function isBillingMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

function monthIndex(month: BillingMonth): number {
  const [y, m] = month.split('-').map(Number);
  return y! * 12 + (m! - 1);
}

function monthFromIndex(index: number): BillingMonth {
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${y}-${String(m).padStart(2, '0')}`;
}

/** The first and last day of a calendar month. */
export function monthPeriod(month: BillingMonth): Period {
  const start = `${month}-01`;
  const end = addDays(`${monthFromIndex(monthIndex(month) + 1)}-01`, -1);
  return { start, end };
}

/**
 * The billing period that starts in `month`, for a contract that started on `contractStart`.
 *
 * Periods are whole calendar months, counted from the month the contract started: a quarterly
 * contract that started on 15 March 2026 has periods Mar-May, Jun-Aug, ... The first period's
 * partial month is handled by proration, not by shifting the period.
 *
 * Returns undefined when no period starts in that month (e.g. the second month of a quarter) or the
 * contract has ended before the month. A period that runs past the contract end keeps its full
 * length, so proration still divides by the whole period; the lines' own end dates cut it short.
 */
export function periodStartingIn(contractStart: IsoDate, frequency: BillingFrequency, month: BillingMonth, contractEnd: IsoDate | null = null): Period | undefined {
  if (contractEnd !== null && monthPeriod(month).start > contractEnd) return undefined;
  const first = monthIndex(assertIsoDate(contractStart, 'contractStart').slice(0, 7));
  const target = monthIndex(month);
  const months = MONTHS_PER_PERIOD[frequency];
  if (target < first || (target - first) % months !== 0) return undefined;
  return { start: monthPeriod(month).start, end: monthPeriod(monthFromIndex(target + months - 1)).end };
}

/** Number of days in an inclusive period. */
export function daysIn(period: Period): number {
  const ms = Date.parse(`${period.end}T00:00:00Z`) - Date.parse(`${period.start}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}

/** The overlap of two inclusive periods; `end` null means open-ended. Undefined when they don't meet. */
export function overlap(period: Period, from: IsoDate, to: IsoDate | null): Period | undefined {
  const start = from > period.start ? from : period.start;
  const end = to !== null && to < period.end ? to : period.end;
  return start <= end ? { start, end } : undefined;
}
