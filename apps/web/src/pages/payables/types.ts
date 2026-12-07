/** Shapes of the payables API (apps/api/src/payables). */

export type SupplierInvoiceState = 'draft' | 'received' | 'in_approval' | 'approved' | 'rejected' | 'paid';
export type TaxTreatment = 'domestic_vat' | 'reverse_charge_eu' | 'import_non_eu' | 'no_vat';

export interface InvoiceCheck {
  code: string;
  severity: 'block' | 'hold' | 'warn';
  message: string;
}

export interface SupplierInvoice {
  id: string;
  source: 'mer' | 'upload' | 'email';
  supplierId: string | null;
  supplierName: string | null;
  senderName: string | null;
  senderTaxId: string | null;
  merElectronicId: string | null;
  merStatus: string | null;
  documentType: 'invoice' | 'credit_note';
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  deliveryPeriod: string | null;
  currency: string | null;
  netTotal: string | null;
  vatTotal: string | null;
  total: string | null;
  taxBreakdown: { category: string | null; rate: string | null; taxableAmount: string; taxAmount: string }[];
  lines: { id: string | null; name: string | null; quantity: string | null; unitCode: string | null; netAmount: string; vatCategory: string | null; vatRate: string | null; kpd: string | null }[];
  iban: string | null;
  paymentReference: string | null;
  poReference: string | null;
  taxTreatment: TaxTreatment | null;
  costCenter: string | null;
  description: string | null;
  state: SupplierInvoiceState;
  checks: InvoiceCheck[];
  onHold: boolean;
  holdReleaseNote: string | null;
  enteredBy: string | null;
  receivedAt: string;
  approvalId: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  rejectionReasonType: 'N' | 'U' | 'O' | null;
  rejectionReport: 'queued' | 'reported' | 'failed' | 'not_needed' | null;
  rejectionReportDue: string | null;
  rejectionReportError: string | null;
  paidOn: string | null;
  paidReference: string | null;
  documents: { id: string; fileName: string; mediaType: string; sizeBytes: number; createdAt: string }[];
}

export interface Supplier {
  id: string;
  name: string;
  country: string;
  oib: string | null;
  vatId: string | null;
  taxId: string | null;
  street: string | null;
  postalCode: string | null;
  city: string | null;
  emailDomains: string[];
  paymentTermsDays: number;
  defaultCostCenter: string | null;
  status: 'active' | 'blocked';
  bankAccounts: { id: string; iban: string; verification: string; validFrom: string; endedAt: string | null; endedReason: string | null }[];
  pendingBankChange: { id: string; iban: string; requestedAt: string } | null;
}

type L = (hr: string, en: string) => string;

/** Kept in step with payables.controller.ts. */
export const ENTRY_ROLES = ['supplier_invoice_entry', 'ap_clerk', 'billing_admin', 'finance_approver', 'org_owner'];
export const REVIEW_ROLES = ['ap_clerk', 'finance_approver', 'billing_admin', 'org_owner'];
export const PAYER_ROLES = ['treasury', 'finance_approver', 'org_owner'];
export const SUPPLIER_EDITOR_ROLES = ['ap_clerk', 'supplier_invoice_entry', 'billing_admin', 'finance_approver', 'org_owner'];

export function stateText(s: SupplierInvoiceState, L: L): string {
  return {
    draft: L('Nacrt', 'Draft'),
    received: L('Zaprimljeno', 'Received'),
    in_approval: L('Na odobrenju', 'In approval'),
    approved: L('Odobreno', 'Approved'),
    rejected: L('Odbijeno', 'Rejected'),
    paid: L('Plaćeno', 'Paid'),
  }[s];
}

export const STATE_TONE: Record<SupplierInvoiceState, string> = { draft: 'warn', received: 'info', in_approval: 'warn', approved: 'ok', rejected: 'bad', paid: 'ok' };

export function treatmentText(t: TaxTreatment, L: L): string {
  return {
    domestic_vat: L('Tuzemni PDV (pretporez)', 'Domestic VAT (input VAT)'),
    reverse_charge_eu: L('Prijenos porezne obveze, usluga iz EU (samoobračun)', 'Reverse charge, EU service (self-assessed)'),
    import_non_eu: L('Uvoz usluge izvan EU (samoobračun)', 'Import of service from outside the EU (self-assessed)'),
    no_vat: L('Bez PDV-a', 'No VAT'),
  }[t];
}

export function rejectionReportText(r: NonNullable<SupplierInvoice['rejectionReport']>, L: L): string {
  return {
    queued: L('Čeka slanje na MER', 'Waiting to be sent to MER'),
    reported: L('Prijavljeno Poreznoj upravi', 'Reported to the Tax Administration'),
    failed: L('Prijava nije uspjela', 'Report failed'),
    not_needed: L('Nije potrebna (nije e-račun)', 'Not needed (not an e-invoice)'),
  }[r];
}

export function reasonTypeText(t: 'N' | 'U' | 'O', L: L): string {
  return {
    N: L('Neslaganje podataka koje ne utječe na porez', 'Data discrepancy not affecting tax'),
    U: L('Neslaganje podataka koje utječe na porez', 'Data discrepancy affecting tax'),
    O: L('Ostalo', 'Other'),
  }[t];
}
