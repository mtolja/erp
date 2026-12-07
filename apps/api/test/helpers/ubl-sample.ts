import type { InvoiceDocument } from '../../src/documents/invoice-document.js';
import { DEFAULT_TEMPLATE } from '../../src/documents/template-settings.js';
import { invoiceUbl } from '../../src/documents/ubl/invoice-ubl.js';

/**
 * A supplier's e-invoice to us, as MER would deliver it: built with our own HR CIUS 2025 writer,
 * with the supplier as seller and our company as buyer. 1,000.00 + 25 % VAT = 1,250.00.
 */
export function supplierUbl(over: { number?: string; supplierOib?: string; supplierName?: string; iban?: string; net?: string } = {}): string {
  const net = over.net ?? '1000.00';
  const vat = (Number(net) * 0.25).toFixed(2);
  const total = (Number(net) + Number(vat)).toFixed(2);
  const oib = over.supplierOib ?? '69435151530';
  const doc: InvoiceDocument = {
    schema: 'erp.invoice.snapshot/1',
    documentType: 'invoice',
    kind: 'combined',
    number: over.number ?? '5521-1-1',
    currency: 'EUR',
    language: 'hr',
    invoiceDate: '2026-12-01',
    dueDate: '2026-12-31',
    issuedAt: '2026-12-01T08:00:00.000Z',
    servicePeriod: { start: '2026-11-01', end: '2026-11-30' },
    contractNumber: null,
    poNumber: 'SPO-2026-077',
    lineNetTotal: net,
    taxTotal: vat,
    grandTotal: total,
    taxBreakdown: [{ category: 'S', rate: '25', exemptionCode: null, taxableAmount: net, taxAmount: vat }],
    discounts: [],
    legalTexts: [],
    paymentReference: { model: 'HR00', reference: '5521' },
    seller: { name: over.supplierName ?? 'Oblak Hosting d.o.o.', oib, vatId: `HR${oib}`, street: 'Savska 10', postalCode: '10000', city: 'Zagreb', country: 'HR', email: 'racuni@oblak.example' },
    sellerBankAccount: { bank: 'Erste', iban: over.iban ?? 'HR1723600001101234565', bic: 'ESBCHR22' },
    buyer: { number: 'D-1', legalName: 'Naša tvrtka d.o.o.', country: 'HR', oib: '48095907210', vatId: 'HR48095907210', taxId: null, street: 'Ilica 1', postalCode: '10000', city: 'Zagreb' },
    billingAccount: { code: 'X', name: 'X' },
    template: DEFAULT_TEMPLATE,
    operator: { oib, name: 'Ana Horvat' },
    lines: [
      { position: 1, itemCode: 'HOST', name: 'Cloud hosting, studeni', note: '', unitCode: 'MON', quantity: '1', unitPrice: net, fraction: '1', grossAmount: net, lineDiscountPercent: null, lineDiscountAmount: '0.00', netAmount: net, invoiceDiscount: '0.00', taxableAmount: net, explanation: '', servicePeriod: { start: '2026-11-01', end: '2026-11-30' }, vatCategory: 'S', vatRate: '25', kpdCode: '63.11.19' },
    ],
  } as unknown as InvoiceDocument;
  return invoiceUbl(doc);
}
