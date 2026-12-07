export type AgingBucket = 'not_due' | 'd1_30' | 'd31_60' | 'd61_90' | 'over_90';

export interface InvoiceBalance {
  invoiceId: string;
  number: string;
  customerId: string;
  customerName: string;
  invoiceDate: string;
  dueDate: string;
  currency: string;
  invoiced: string;
  corrected: string;
  settled: string;
  open: string;
  daysPastDue: number;
  bucket: AgingBucket;
  whtClaim: { id: string; amount: string; status: string } | null;
  delivery: string | null;
}

export interface CurrencySummary {
  currency: string;
  open: string;
  invoices: number;
  overdue: string;
  overdueInvoices: number;
  overdueShare: string;
  dueNext7: string;
  dueNext30: string;
  whtClaims: string;
  buckets: Record<AgingBucket, string>;
}

export interface PaymentRow {
  id: string;
  customerId: string | null;
  customerName: string | null;
  receivedOn: string;
  amount: string;
  currency: string;
  bank: string;
  payerName: string | null;
  reference: string | null;
  allocated: string;
  unapplied: string;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface Allocation {
  id: string;
  kind: 'payment' | 'write_off';
  paymentId: string | null;
  invoiceId?: string;
  number?: string;
  receivedOn?: string | null;
  reference?: string | null;
  amount: string;
  reason?: string | null;
  createdAt: string;
  reversedAt: string | null;
  reversalReason: string | null;
  merReport: string | null;
  merError: string | null;
}

export function bucketText(b: AgingBucket, L: (hr: string, en: string) => string): string {
  return { not_due: L('nije dospjelo', 'not yet due'), d1_30: '1–30', d31_60: '31–60', d61_90: '61–90', over_90: L('preko 90', 'over 90') }[b];
}

export function claimStatusText(s: string, L: (hr: string, en: string) => string): string {
  return ({ claimed: L('potraživano od kupca', 'claimed from customer'), paid: L('plaćeno', 'paid'), disputed: L('sporno', 'disputed'), written_off: L('otpisano', 'written off') } as Record<string, string>)[s] ?? s;
}

export const PAYMENT_ROLES = ['finance_approver', 'treasury', 'billing_admin', 'org_owner'];

/** Whether MER has been told about a payment (fiscalization markPaid). */
export function merReportText(s: string | null, L: (hr: string, en: string) => string): string {
  if (!s) return '—';
  return ({ queued: L('čeka', 'queued'), reported: L('prijavljeno', 'reported'), failed: L('greška', 'failed'), not_needed: L('nije potrebno', 'not needed') } as Record<string, string>)[s] ?? s;
}
