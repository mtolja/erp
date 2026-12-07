import { dec } from '../money/index.js';
import { isValidIban, isValidOib, normalizeIban } from '../parties/identifiers.js';

/**
 * Checks on a received supplier invoice before anyone approves it (spec §4.5.2): required data,
 * arithmetic, identifiers, and the bank-detail fraud check (gap review C5). Pure: the service
 * adds the duplicate check, which needs the database.
 */

export interface SupplierInvoiceFacts {
  supplierKnown: boolean;
  supplierCountry: string | null;
  supplierOib: string | null;
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  currency: string | null;
  netTotal: string | null;
  vatTotal: string | null;
  total: string | null;
  /** VAT breakdown as on the invoice. */
  breakdown: { taxableAmount: string; taxAmount: string }[];
  /** Line net amounts as on the invoice (MER documents; manual entries may have none). */
  lineNets: string[];
  iban: string | null;
  /** The supplier's approved IBANs (from maker-checker approved bank details). */
  approvedIbans: string[];
  taxTreatment: string | null;
  costCenter: string | null;
}

export interface InvoiceCheck {
  code: string;
  /** hold = must be resolved or released by a second person; block = data must be fixed; warn = shown only. */
  severity: 'block' | 'hold' | 'warn';
  message: string;
}

/** Amounts may differ by a cent through rounding on the supplier's side. */
const TOLERANCE = dec('0.01');

export function checkSupplierInvoice(f: SupplierInvoiceFacts): InvoiceCheck[] {
  const out: InvoiceCheck[] = [];
  const block = (code: string, message: string) => out.push({ code, severity: 'block', message });

  if (!f.supplierKnown) block('supplier_unknown', 'The supplier is not in the supplier list yet; add it (bank details need approval) and link the invoice');
  for (const [field, value] of [['number', f.number], ['issue date', f.issueDate], ['due date', f.dueDate], ['currency', f.currency], ['net amount', f.netTotal], ['VAT amount', f.vatTotal], ['total', f.total], ['tax treatment', f.taxTreatment], ['cost centre', f.costCenter]] as const) {
    if (!value) block('missing_field', `The ${field} is missing`);
  }
  if (f.issueDate && f.dueDate && f.dueDate < f.issueDate) block('due_before_issue', `The due date ${f.dueDate} is before the invoice date ${f.issueDate}`);
  if (f.supplierCountry === 'HR' && f.supplierOib && !isValidOib(f.supplierOib)) block('invalid_oib', `The supplier OIB ${f.supplierOib} fails its check digit`);

  if (f.netTotal && f.vatTotal && f.total) {
    const diff = dec(f.netTotal).plus(f.vatTotal).minus(f.total).abs();
    if (diff.greaterThan(TOLERANCE)) block('arithmetic', `Net ${f.netTotal} + VAT ${f.vatTotal} does not equal the total ${f.total}`);
  }
  if (f.breakdown.length && f.vatTotal) {
    const vat = f.breakdown.reduce((s, b) => s.plus(b.taxAmount), dec('0'));
    if (vat.minus(f.vatTotal).abs().greaterThan(TOLERANCE)) block('arithmetic', `The VAT breakdown adds up to ${vat.toFixed(2)}, not ${f.vatTotal}`);
  }
  if (f.lineNets.length && f.netTotal) {
    const lines = f.lineNets.reduce((s, n) => s.plus(n), dec('0'));
    // Document-level allowances or charges can explain a difference, so this is a warning only.
    if (lines.minus(f.netTotal).abs().greaterThan(TOLERANCE)) out.push({ code: 'lines_differ', severity: 'warn', message: `The lines add up to ${lines.toFixed(2)}, the net total is ${f.netTotal} (document discounts or charges?)` });
  }

  // Bank details (C5): a new or different IBAN is held until verified by a call-back to a known contact.
  if (f.iban) {
    if (!isValidIban(f.iban)) block('invalid_iban', `The IBAN ${f.iban} is not valid`);
    else if (f.supplierKnown && !f.approvedIbans.map(normalizeIban).includes(normalizeIban(f.iban))) {
      out.push({ code: 'iban_unverified', severity: 'hold', message: f.approvedIbans.length ? `The IBAN ${normalizeIban(f.iban)} differs from the supplier's approved bank details; verify it by calling a known contact before approving` : `The supplier has no approved bank details; verify ${normalizeIban(f.iban)} by calling a known contact` });
    }
  }
  return out;
}

/** Croatian rule (gap review C3, verified): a rejection of a received e-invoice is reported by the 20th of the following month. */
export function rejectionReportDue(receivedOn: string): string {
  const [y, m] = receivedOn.split('-').map(Number) as [number, number];
  const next = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 };
  return `${next.y}-${String(next.m).padStart(2, '0')}-20`;
}
