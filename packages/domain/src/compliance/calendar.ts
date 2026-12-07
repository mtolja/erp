/**
 * The compliance calendar's monthly deadlines and the month periods they belong to (gap review C3).
 * Pure functions: dates are yyyy-mm-dd strings, periods are yyyy-mm.
 */

export type DeadlineKey = 'bookkeeper_package' | 'month_close' | 'mer_reports' | 'vat_return';

export interface MonthlyDeadline {
  key: DeadlineKey;
  /** The month the work is about, yyyy-mm. */
  period: string;
  due: string;
  category: 'mer' | 'tax' | 'internal';
  titleHr: string;
  titleEn: string;
  /** Why the date is what it is, and whether it is verified. */
  basis: string;
}

const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isPeriod(p: string): boolean {
  return PERIOD.test(p);
}

/** yyyy-mm of a yyyy-mm-dd date. */
export function periodOf(date: string): string {
  return date.slice(0, 7);
}

export function nextPeriod(p: string): string {
  const [y, m] = split(p);
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
}

export function previousPeriod(p: string): string {
  const [y, m] = split(p);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

export function firstDay(p: string): string {
  return `${p}-01`;
}

export function lastDay(p: string): string {
  const [y, m] = split(p);
  return `${p}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

/** The periods from `from` to `to`, both included. */
export function periodsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let p = from; p <= to && out.length < 240; p = nextPeriod(p)) out.push(p);
  return out;
}

/**
 * What must happen after the end of `period`, in the order it should happen: package to the
 * bookkeeper, month-end check and close, then the legal deadlines on the 20th.
 */
export function monthlyDeadlines(period: string): MonthlyDeadline[] {
  if (!isPeriod(period)) throw new Error(`Not a period (yyyy-mm): ${period}`);
  const next = nextPeriod(period);
  const label = `${period.slice(5)}/${period.slice(0, 4)}`;
  return [
    {
      key: 'bookkeeper_package',
      period,
      due: `${next}-05`,
      category: 'internal',
      titleHr: `Paket za knjigovođu ${label}`,
      titleEn: `Bookkeeper package ${label}`,
      basis: 'Guess: early enough for the bookkeeper to prepare the VAT return by the 20th.',
    },
    {
      key: 'month_close',
      period,
      due: `${next}-15`,
      category: 'internal',
      titleHr: `Provjera i zaključak mjeseca ${label}`,
      titleEn: `Month-end check and close ${label}`,
      basis: 'Guess: leaves five days to fix what the check finds before the MER deadline.',
    },
    {
      key: 'mer_reports',
      period,
      due: `${next}-20`,
      category: 'mer',
      titleHr: `MER: prijava odbijenih e-računa i naplate za ${label}`,
      titleEn: `MER: rejected e-invoices and payments for ${label} reported`,
      basis: 'Rejections: verified (Porezna uprava, by the 20th of the following month). Payments: guess, same deadline (gap review C3).',
    },
    {
      key: 'vat_return',
      period,
      due: `${next}-20`,
      category: 'tax',
      titleHr: `PDV prijava i zbirna prijava (ZP) za ${label} (knjigovođa)`,
      titleEn: `VAT return and EC sales list (ZP) for ${label} (bookkeeper)`,
      basis: 'Croatian VAT Act: return and ZP by the 20th of the following month for monthly filers (confirm the company files monthly); filed by the bookkeeper.',
    },
  ];
}

function split(p: string): [number, number] {
  const m = PERIOD.exec(p);
  if (!m) throw new Error(`Not a period (yyyy-mm): ${p}`);
  return [Number(m[1]), Number(m[2])];
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
