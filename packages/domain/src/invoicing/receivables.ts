/**
 * Receivables arithmetic (spec §6 "Accounts receivable and overdue invoices"): days past due and
 * the aging bucket of an open invoice as of a date, and payment-reference matching.
 */

export type AgingBucket = 'not_due' | 'd1_30' | 'd31_60' | 'd61_90' | 'over_90';

export const AGING_BUCKETS: readonly AgingBucket[] = ['not_due', 'd1_30', 'd31_60', 'd61_90', 'over_90'];

/** Whole days from the due date to the as-of date; 0 or less = not overdue. Dates are yyyy-mm-dd. */
export function daysPastDue(dueDate: string, asOf: string): number {
  return Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000);
}

/** Overdue means the due date is before the as-of date (spec: "due date is before that date"). */
export function agingBucket(dueDate: string, asOf: string): AgingBucket {
  const days = daysPastDue(dueDate, asOf);
  if (days <= 0) return 'not_due';
  if (days <= 30) return 'd1_30';
  if (days <= 60) return 'd31_60';
  if (days <= 90) return 'd61_90';
  return 'over_90';
}

/**
 * Payment references as people and banks write them differ in spaces and case
 * ("HR00 26-11-2", "HR0026-11-2", "hr00 26-11-2"). Compare without spaces, upper case.
 */
export function normalizeReference(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, '').toUpperCase();
}
