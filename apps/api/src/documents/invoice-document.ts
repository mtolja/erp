import type { TemplateSnapshot } from './template-settings.js';

/**
 * The fields of an invoice snapshot (schema erp.invoice.snapshot/1) that printed documents use.
 * Issued invoices are printed from their frozen snapshot; previews from the same shape built from
 * live data, with number and payment reference still empty.
 */
export interface InvoiceDocument {
  schema: string;
  documentType: 'invoice' | 'credit_note' | 'storno';
  kind: string;
  number: string | null;
  currency: string;
  language: string;
  invoiceDate: string;
  dueDate: string;
  issuedAt?: string | null;
  servicePeriod: { start: string; end: string };
  contractNumber: string | null;
  poNumber: string | null;
  lineNetTotal: string;
  taxTotal: string;
  grandTotal: string;
  taxBreakdown: { category: string; rate: string | null; exemptionCode: string | null; taxableAmount: string; taxAmount: string }[];
  discounts: { label: string; total: string }[];
  legalTexts: { key: string; text: string }[];
  paymentReference: { model: string; reference: string } | null;
  seller: { name: string; oib: string; vatId: string | null; street: string; postalCode: string; city: string; country: string; email: string | null };
  sellerBankAccount: { bank: string; iban: string; bic: string } | null;
  buyer: { number: string; legalName: string; country: string; oib: string | null; vatId: string | null; taxId: string | null; street: string; postalCode: string; city: string };
  billingAccount: { code: string; name: string } | null;
  template: TemplateSnapshot;
  lines: {
    position: number;
    itemCode: string;
    name: string;
    note: string;
    unitCode: string;
    quantity: string;
    unitPrice: string;
    fraction: string;
    grossAmount: string;
    lineDiscountPercent: string | null;
    lineDiscountAmount: string;
    netAmount: string;
    servicePeriod: { start: string; end: string };
    vatCategory: string | null;
    vatRate: string | null;
    kpdCode: string | null;
  }[];
}
