import { describe, expect, it } from 'vitest';
import type { InvoiceDocument } from './invoice-document.js';
import { invoiceDocDefinition } from './invoice-pdf.js';
import { formatAmount, formatDate, formatQuantity, formatRate } from './labels.js';
import { DEFAULT_TEMPLATE } from './template-settings.js';

describe('number formats', () => {
  it('formats money exactly, Croatian and English style', () => {
    expect(formatAmount('1234567.5', 'hr')).toBe('1.234.567,50');
    expect(formatAmount('1234567.5', 'en')).toBe('1,234,567.50');
    expect(formatAmount('-12.30', 'hr')).toBe('-12,30');
    // Never cuts digits that matter.
    expect(formatAmount('0.0125', 'en')).toBe('0.0125');
  });

  it('formats quantities, rates and dates', () => {
    expect(formatQuantity('2.5000', 'hr')).toBe('2,5');
    expect(formatQuantity('1200.0000', 'en')).toBe('1,200');
    expect(formatRate('25.0000', 'hr')).toBe('25 %');
    expect(formatRate('13.0000', 'en')).toBe('13%');
    expect(formatDate('2026-11-30', 'hr')).toBe('30.11.2026.');
    expect(formatDate('2026-11-30', 'en')).toBe('30/11/2026');
  });
});

const doc = (over: Partial<InvoiceDocument> = {}): InvoiceDocument => ({
  schema: 'erp.invoice.snapshot/1',
  documentType: 'invoice',
  kind: 'combined',
  number: '7-1-1',
  currency: 'EUR',
  language: 'en',
  invoiceDate: '2026-11-30',
  dueDate: '2026-12-15',
  issuedAt: '2026-11-30T09:00:00.000Z',
  servicePeriod: { start: '2026-11-01', end: '2026-11-30' },
  contractNumber: 'UG-1',
  poNumber: 'PO-77',
  lineNetTotal: '90.00',
  taxTotal: '0.00',
  grandTotal: '90.00',
  taxBreakdown: [{ category: 'O', rate: '0', exemptionCode: 'VATEX-EU-O', taxableAmount: '90.00', taxAmount: '0.00' }],
  discounts: [{ label: 'Loyalty 10%', total: '10.00' }],
  legalTexts: [{ key: 'vat.outside_scope', text: 'Not subject to Croatian VAT.' }],
  paymentReference: { model: 'HR00', reference: '26-11-7' },
  seller: { name: 'Seller d.o.o.', oib: '48095907210', vatId: 'HR48095907210', street: 'Ilica 1', postalCode: '10000', city: 'Zagreb', country: 'HR', email: null },
  sellerBankAccount: { bank: 'PBZ', iban: 'HR3523400091100123450', bic: 'PBZGHR2X' },
  buyer: { number: 'K-1', legalName: 'Buyer LLC', country: 'RS', oib: null, vatId: null, taxId: '100000001', street: 'Main 1', postalCode: '11000', city: 'Beograd' },
  billingAccount: { code: 'BA-1', name: 'Main' },
  template: { ...DEFAULT_TEMPLATE, show: { kpd: false, contractPo: false, terms: true } },
  lines: [
    { position: 1, itemCode: 'SUB', name: 'Subscription', note: '', unitCode: 'MON', quantity: '1', unitPrice: '100.00', fraction: '1', grossAmount: '100.00', lineDiscountPercent: null, lineDiscountAmount: '0.00', netAmount: '100.00', invoiceDiscount: '10.00', taxableAmount: '90.00', explanation: '1 × 100.00', servicePeriod: { start: '2026-11-01', end: '2026-11-30' }, vatCategory: 'O', vatRate: '0', kpdCode: '58.29.36' },
  ],
  ...over,
});

/** All printed strings of a pdfmake definition, to check what the document says without rendering it. */
function words(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(words).join(' ');
  if (node && typeof node === 'object') return Object.entries(node).filter(([k]) => !['image', 'fillColor', 'color', 'layout', 'font'].includes(k)).map(([, v]) => words(v)).join(' ');
  return '';
}

describe('invoice document definition', () => {
  it('prints legal content and the discount reconciliation, and hides optional elements that are switched off', () => {
    const d = invoiceDocDefinition(doc(), {}, { preview: false });
    const text = words(d.content);
    expect(text).toContain('INVOICE');
    expect(text).toContain('7-1-1');
    expect(text).toContain('Not subject to Croatian VAT.');
    expect(text).toContain('Lines total');
    expect(text).toContain('Loyalty 10%');
    expect(text).toContain('-10.00 EUR');
    expect(text).toContain('HR00 26-11-7');
    expect(text).toContain('HR35 2340 0091 1001 2345 0');
    expect(text).toContain(DEFAULT_TEMPLATE.terms.wht.en.slice(0, 30));
    expect(text).not.toContain('KPD 58.29.36');
    expect(text).not.toContain('PO-77');
    expect(d.watermark).toBeUndefined();
  });

  it('marks a preview and leaves the terms off for Croatian buyers', () => {
    const d = invoiceDocDefinition(doc({ number: null, paymentReference: null, language: 'hr', buyer: { ...doc().buyer, country: 'HR' } }), {}, { preview: true });
    const text = words(d.content);
    expect(d.watermark).toMatchObject({ text: 'NACRT' });
    expect(text).toContain('bez broja');
    expect(text).toContain('Kod za plaćanje ispisuje se na izdanom računu.');
    expect(text).not.toContain(DEFAULT_TEMPLATE.terms.wht.hr.slice(0, 30));
  });

  it('is deterministic for the same snapshot', () => {
    expect(JSON.stringify(invoiceDocDefinition(doc(), {}, { preview: false }))).toBe(JSON.stringify(invoiceDocDefinition(doc(), {}, { preview: false })));
  });
});
