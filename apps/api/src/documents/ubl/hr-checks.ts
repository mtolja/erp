import type { InvoiceDocument } from '../invoice-document.js';

export interface EInvoiceProblem {
  code: string;
  message: string;
  /** Line position for line-level problems (spec §4.8: line-specific errors). */
  line?: number;
}

/** KPD 2025 codes are at least six digits, written like 58.29.36 or 58.29.36.1 (spec §4.8 v2). */
const KPD = /^\d{2}\.\d{2}\.\d{2}(\.\d{1,2})?$/;

/**
 * What a Croatian e-invoice needs before it may go to MER, checked on the issued snapshot.
 * These are our own pre-checks; MER's validator remains the final word (PR 13).
 */
export function checkHrEInvoice(doc: InvoiceDocument): EInvoiceProblem[] {
  const problems: EInvoiceProblem[] = [];
  if (!doc.number) problems.push({ code: 'not_issued', message: 'Only issued invoices can be sent' });
  if (!/^\d{11}$/.test(doc.seller.oib)) problems.push({ code: 'seller_oib', message: 'Our OIB is missing or not 11 digits (legal entity settings)' });
  if (!doc.buyer.oib || !/^\d{11}$/.test(doc.buyer.oib)) problems.push({ code: 'buyer_oib', message: `Customer ${doc.buyer.legalName} has no valid OIB; it is the e-invoice address` });
  if (doc.buyer.country !== 'HR') problems.push({ code: 'buyer_not_hr', message: 'Invoices to foreign buyers are outside the Croatian e-invoice duty; send them by email' });
  // HR-BR-9: the operator's OIB is required.
  if (!doc.operator?.oib) problems.push({ code: 'operator_missing', message: 'The issuing operator (OIB) is missing; the invoice was issued before e-invoicing support' });
  if (doc.documentType === 'invoice' && !doc.paymentReference) problems.push({ code: 'payment_reference', message: 'The payment reference is missing' });
  if (doc.documentType !== 'credit_note') {
    for (const l of doc.lines) {
      if (!l.kpdCode) problems.push({ code: 'kpd_missing', message: `Line ${l.position} (${l.itemCode}) has no KPD code`, line: l.position });
      else if (!KPD.test(l.kpdCode)) problems.push({ code: 'kpd_invalid', message: `Line ${l.position} (${l.itemCode}) has KPD "${l.kpdCode}", which is not a valid KPD 2025 code`, line: l.position });
    }
  }
  return problems;
}
