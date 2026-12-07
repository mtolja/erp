/** Business dates are plain 'YYYY-MM-DD' strings: no time zone, compared as text. */
export type IsoDate = string;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function assertIsoDate(value: string, field = 'date'): IsoDate {
  if (!isIsoDate(value)) throw new RangeError(`${field} must be a date like 2026-12-31, got "${value}"`);
  return value;
}

/** The day before a date, e.g. to close the previous price version when a new one starts. */
export function dayBefore(date: IsoDate): IsoDate {
  const d = new Date(`${assertIsoDate(date)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const d = new Date(`${assertIsoDate(date)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Inclusive range check; `to` null means open-ended. */
export function isWithin(date: IsoDate, from: IsoDate, to: IsoDate | null): boolean {
  return date >= from && (to === null || date <= to);
}

export interface Dated {
  validFrom: IsoDate;
  validTo: IsoDate | null;
}

/** Pick the version valid on `date` from effective-dated versions (prices, KPD, tax rules). */
export function versionOn<T extends Dated>(versions: readonly T[], date: IsoDate): T | undefined {
  return versions.find((v) => isWithin(date, v.validFrom, v.validTo));
}
