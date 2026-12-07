/** Shapes of the compliance and bookkeeper API (apps/api/src/compliance). */

export interface CalendarItem {
  id: string;
  kind: 'deadline' | 'event';
  key: string | null;
  period: string | null;
  due: string;
  category: 'regulatory' | 'tax' | 'mer' | 'internal';
  titleHr: string;
  titleEn: string;
  note: string | null;
  status: 'done' | 'open' | 'external';
  overdue: boolean;
  doneAt: string | null;
  link: string | null;
}

export interface MonthEndCheck {
  code: string;
  severity: 'block' | 'warn';
  title: string;
  action: string;
  items: { label: string; detail: string | null; link: string | null }[];
}

export interface PeriodStatus {
  period: string;
  ended: boolean;
  checks: MonthEndCheck[];
  canClose: boolean;
  close: { state: 'closed' | 'reopened'; note: string | null; closedBy: string; closedAt: string; reopenedAt: string | null; reopenReason: string | null; checks: MonthEndCheck[] } | null;
}

export interface BookkeeperSettings {
  recipientName: string;
  recipientEmail: string;
  linkValidDays: number;
}

export interface BookkeeperPackage {
  id: string;
  period: string;
  version: number;
  state: 'prepared' | 'sent' | 'superseded';
  fileName: string;
  sizeBytes: number;
  sha256: string;
  contents: { period: string; outbound: { total: number; pdfs: number; viaMer: number; numbers: string[] }; inbound: { files: number; viaMer: number; pending: number; ids: string[] } };
  preparedAt: string;
  sentAt: string | null;
  sentTo: string | null;
  linkExpiresAt: string | null;
  downloads: { at: string; ip: string | null }[];
}

/** Kept in step with compliance.controller.ts. */
export const CLOSER_ROLES = ['finance_approver', 'tax_manager', 'org_owner'];
export const CALENDAR_EDITOR_ROLES = ['tax_manager', 'finance_approver', 'org_owner'];
export const PACKAGE_ROLES = ['finance_approver', 'tax_manager', 'treasury', 'org_owner'];

/** The month before today's in Zagreb: the one usually being closed. */
export function lastMonth(): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb' }).format(new Date());
  const [y, m] = today.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

export function addMonths(period: string, n: number): string {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
