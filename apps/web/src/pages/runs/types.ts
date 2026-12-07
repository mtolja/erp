export interface Problem {
  severity: 'block' | 'warn';
  code: string;
  message: string;
}

export interface InvoiceSummary {
  id: string;
  groupId: string;
  kind: 'combined' | 'licences' | 'services';
  status: string;
  number?: string | null;
  customerId: string;
  customerName: string;
  contractNumber: string | null;
  currency: string;
  lineNetTotal: string;
  taxTotal: string;
  grandTotal: string;
  problems: Problem[];
}

export interface RunView {
  id: string;
  billingMonth: string;
  invoiceDate: string;
  status: 'calculated' | 'pending_approval' | 'finalized' | 'cancelled';
  calculatedAt: string;
  approvalId: string | null;
  finalizedAt: string | null;
  blocking: number;
  warnings: number;
  invoices?: InvoiceSummary[];
}

export interface InvoiceDetail {
  id: string;
  runId: string | null;
  groupId: string;
  kind: InvoiceSummary['kind'];
  documentType: 'invoice' | 'storno' | 'credit_note';
  status: string;
  customerId: string;
  customerName: string;
  customerNumber: string;
  contractId: string | null;
  contractNumber: string | null;
  poNumber: string | null;
  number: string | null;
  paymentReference: { model: string; reference: string } | null;
  issuedAt: string | null;
  snapshotHash: string | null;
  currency: string;
  language: string;
  invoiceDate: string;
  dueDate: string;
  servicePeriod: { start: string; end: string };
  lineNetTotal: string;
  taxTotal: string;
  grandTotal: string;
  taxBreakdown: { category: string; rate: string; exemptionCode: string | null; taxableAmount: string; taxAmount: string }[];
  discounts: { discountId: string; label: string; total: string; capped: boolean }[];
  legalTexts: { key: string; text: string }[];
  problems: Problem[];
  lines: {
    position: number;
    itemCode: string;
    name: string;
    note: string;
    unitCode: string;
    quantity: string;
    unitPrice: string;
    grossAmount: string;
    lineDiscountAmount: string;
    netAmount: string;
    invoiceDiscount: string;
    taxableAmount: string;
    servicePeriod: { start: string; end: string };
    explanation: string;
    whtType: string;
    vatCategory: string | null;
    vatRate: string | null;
    kpdCode: string | null;
    taxDecision: { status: string; ruleId?: string; ruleSetVersion?: number | null; message?: string };
  }[];
}

export function kindText(kind: string, L: (hr: string, en: string) => string): string {
  return { combined: '—', licences: L('Licence', 'Licences'), services: L('Održavanje i usluge', 'Maintenance and services') }[kind] ?? kind;
}

export function runStatusText(status: string, L: (hr: string, en: string) => string): string {
  return { calculated: L('pregled', 'preview'), pending_approval: L('čeka odobrenje', 'awaiting approval'), finalized: L('izdano', 'finalized'), cancelled: L('otkazano', 'cancelled') }[status] ?? status;
}

export interface IssuedInvoice {
  id: string;
  number: string;
  kind: InvoiceSummary['kind'];
  documentType: string;
  invoiceDate: string;
  dueDate: string;
  customerId: string;
  customerName: string;
  currency: string;
  grandTotal: string;
  paymentReference: string | null;
  groupId: string;
}
