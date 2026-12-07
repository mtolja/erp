import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { InvoiceDocument } from '../invoice-document.js';
import { DEFAULT_TEMPLATE } from '../template-settings.js';
import { checkHrEInvoice } from './hr-checks.js';
import { HR_CUSTOMIZATION_ID, invoiceUbl, netPrice } from './invoice-ubl.js';

const baseLine = {
  itemCode: 'SUB',
  note: '',
  unitCode: 'MON',
  fraction: '1',
  lineDiscountPercent: null,
  lineDiscountAmount: '0.00',
  invoiceDiscount: '0.00',
  explanation: '',
  servicePeriod: { start: '2026-11-01', end: '2026-11-30' },
  vatCategory: 'S',
  vatRate: '25',
  kpdCode: '58.29.36',
};

/** Croatian buyer, 25 % VAT: a prorated line, a discounted line and an invoice discount. */
const doc = (over: Partial<InvoiceDocument> = {}): InvoiceDocument => ({
  schema: 'erp.invoice.snapshot/1',
  documentType: 'invoice',
  kind: 'combined',
  number: '12-1-1',
  currency: 'EUR',
  language: 'hr',
  invoiceDate: '2026-11-30',
  dueDate: '2026-12-15',
  issuedAt: '2026-11-30T08:05:09.000Z',
  servicePeriod: { start: '2026-11-01', end: '2026-11-30' },
  contractNumber: 'UG-7',
  poNumber: 'PO-2026-07',
  // lines: 240.00 + 90.00 = 330.00; invoice discount 33.00 → 297.00; VAT 74.25
  lineNetTotal: '297.00',
  taxTotal: '74.25',
  grandTotal: '371.25',
  taxBreakdown: [{ category: 'S', rate: '25', exemptionCode: null, taxableAmount: '297.00', taxAmount: '74.25' }],
  discounts: [{ label: 'Partner 10 %', total: '33.00' }],
  legalTexts: [],
  paymentReference: { model: 'HR00', reference: '26-11-12' },
  seller: { name: 'Prodavatelj d.o.o.', oib: '48095907210', vatId: 'HR48095907210', street: 'Ilica 1', postalCode: '10000', city: 'Zagreb', country: 'HR', email: 'racuni@example.hr' },
  sellerBankAccount: { bank: 'PBZ', iban: 'HR35 2340 0091 1001 2345 0', bic: 'PBZGHR2X' },
  buyer: { number: 'K-1', legalName: 'Kupac & Sin d.o.o.', country: 'HR', oib: '12345678903', vatId: 'HR12345678903', taxId: null, street: 'Vukovarska 5', postalCode: '21000', city: 'Split' },
  billingAccount: { code: 'BA-1', name: 'Glavni' },
  template: DEFAULT_TEMPLATE,
  operator: { oib: '48095907210', name: 'Ivana Babić' },
  lines: [
    // 450.00 for 16 of 30 days = 240.00
    { ...baseLine, position: 1, name: 'Pretplata', quantity: '1', unitPrice: '450.00', fraction: '0.5333333333', grossAmount: '240.00', netAmount: '240.00', invoiceDiscount: '24.00', taxableAmount: '216.00', explanation: '1 × 450.00 × 16/30 dana' },
    { ...baseLine, position: 2, itemCode: 'LIC', name: 'Licenca <agent>', quantity: '4', unitPrice: '25.00', grossAmount: '100.00', lineDiscountPercent: '10', lineDiscountAmount: '10.00', netAmount: '90.00', invoiceDiscount: '9.00', taxableAmount: '81.00' },
  ],
  ...over,
});

function wellFormed(xml: string): boolean | null {
  try {
    execFileSync('xmllint', ['--noout', '-'], { input: xml, stdio: ['pipe', 'ignore', 'pipe'] });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; // xmllint not installed
    return false;
  }
}

describe('net price', () => {
  it('keeps quantity × price equal to the gross amount', () => {
    expect(netPrice('100.00', '4')).toBe('25.00');
    expect(netPrice('240.00', '1')).toBe('240.00');
    expect(netPrice('100.00', '3')).toBe('33.333');
    expect(netPrice('-50.00', '-2')).toBe('25.00');
    expect(netPrice('0.01', '1000')).toBe('0.00001');
  });
});

describe('Croatian UBL invoice', () => {
  const xml = invoiceUbl(doc(), { pdf: { bytes: Buffer.from('%PDF-1.3 test'), fileName: 'invoice-12-1-1.pdf' } });

  it('is well-formed XML with the HR CIUS 2025 identifiers', () => {
    expect(wellFormed(xml)).not.toBe(false);
    expect(xml).toContain(`<cbc:CustomizationID>${HR_CUSTOMIZATION_ID}</cbc:CustomizationID>`);
    expect(xml).toContain('<cbc:ProfileID>P2</cbc:ProfileID>');
    expect(xml).toContain('<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>');
    expect(xml).toContain('<cbc:ID>12-1-1</cbc:ID>');
    // 08:05:09 UTC is 09:05:09 in Zagreb in winter.
    expect(xml).toContain('<cbc:IssueTime>09:05:09</cbc:IssueTime>');
  });

  it('addresses both parties by OIB and names the operator', () => {
    expect(xml).toContain('<cbc:EndpointID schemeID="9934">48095907210</cbc:EndpointID>');
    expect(xml).toContain('<cbc:EndpointID schemeID="9934">12345678903</cbc:EndpointID>');
    expect(xml).toMatch(/<cac:SellerContact>\s*<cbc:ID>48095907210<\/cbc:ID>\s*<cbc:Name>Ivana Babić<\/cbc:Name>/);
    expect(xml).toContain('Kupac &amp; Sin d.o.o.');
    expect(xml).toContain('Licenca &lt;agent&gt;');
  });

  it('carries KPD with list CG, HR tax category names, and payment data', () => {
    expect(xml).toContain('<cbc:ItemClassificationCode listID="CG">58.29.36</cbc:ItemClassificationCode>');
    expect(xml).toContain('<cbc:Name>HR:PDV25</cbc:Name>');
    expect(xml).toContain('<cbc:PaymentID>HR00 26-11-12</cbc:PaymentID>');
    expect(xml).toContain('<cbc:ID>HR3523400091100123450</cbc:ID>');
    expect(xml).toContain('<hrextac:OutOfScopeOfVATAmount currencyID="EUR">0.00</hrextac:OutOfScopeOfVATAmount>');
    expect(xml).toContain('mimeCode="application/pdf"');
  });

  it('reconciles: lines − document allowance = tax exclusive; + VAT = payable', () => {
    expect(xml).toContain('<cbc:LineExtensionAmount currencyID="EUR">330.00</cbc:LineExtensionAmount>');
    expect(xml).toContain('<cbc:AllowanceTotalAmount currencyID="EUR">33.00</cbc:AllowanceTotalAmount>');
    expect(xml).toContain('<cbc:TaxExclusiveAmount currencyID="EUR">297.00</cbc:TaxExclusiveAmount>');
    expect(xml).toContain('<cbc:PayableAmount currencyID="EUR">371.25</cbc:PayableAmount>');
    // Line 2: 4 × 25.00 − 10.00 line allowance = 90.00
    expect(xml).toMatch(/<cbc:InvoicedQuantity unitCode="MON">4<\/cbc:InvoicedQuantity>\s*<cbc:LineExtensionAmount currencyID="EUR">90.00</);
    expect(xml).toContain('<cbc:BaseAmount currencyID="EUR">100.00</cbc:BaseAmount>');
    // Prorated line: the description explains it.
    expect(xml).toContain('1 × 450.00 × 16/30 dana');
  });

  it('writes a credit note (381, P9) without KPD and without payment means', () => {
    const credit = invoiceUbl(doc({ documentType: 'credit_note', correctionOf: { number: '9-1-1', issueDate: '2026-10-31' } }));
    expect(wellFormed(credit)).not.toBe(false);
    expect(credit).toContain('<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"');
    expect(credit).toContain('<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>');
    expect(credit).toContain('<cbc:ProfileID>P9</cbc:ProfileID>');
    expect(credit).toContain('<cac:CreditNoteLine>');
    expect(credit).not.toContain('ItemClassificationCode');
    expect(credit).not.toContain('PaymentMeans');
    expect(credit).toMatch(/<cac:BillingReference>\s*<cac:InvoiceDocumentReference>\s*<cbc:ID>9-1-1<\/cbc:ID>\s*<cbc:IssueDate>2026-10-31<\/cbc:IssueDate>/);
  });

  it('writes a storno as a corrective invoice (384, P10) with KPD and a reference to the original', () => {
    const storno = invoiceUbl(doc({ documentType: 'storno', correctionOf: { number: '9-1-1', issueDate: '2026-10-31' } }));
    expect(storno).toContain('<cbc:InvoiceTypeCode>384</cbc:InvoiceTypeCode>');
    expect(storno).toContain('<cbc:ProfileID>P10</cbc:ProfileID>');
    expect(storno).toContain('listID="CG"');
    expect(storno).toContain('<cbc:ID>9-1-1</cbc:ID>');
  });

  it('refuses a document without a number', () => {
    expect(() => invoiceUbl(doc({ number: null }))).toThrow(/issued/);
  });
});

describe('pre-checks before MER', () => {
  it('passes a complete Croatian invoice', () => {
    expect(checkHrEInvoice(doc())).toEqual([]);
  });

  it('names every problem, per line where it applies', () => {
    const bad = doc({ operator: null, buyer: { ...doc().buyer, oib: null }, lines: [{ ...doc().lines[0]!, kpdCode: null }, { ...doc().lines[1]!, kpdCode: '5829' }] });
    expect(checkHrEInvoice(bad).map((p) => [p.code, p.line])).toEqual([
      ['buyer_oib', undefined],
      ['operator_missing', undefined],
      ['kpd_missing', 1],
      ['kpd_invalid', 2],
    ]);
  });

  it('does not ask for KPD on credit notes, and sends foreign buyers elsewhere', () => {
    expect(checkHrEInvoice(doc({ documentType: 'credit_note', lines: [{ ...doc().lines[0]!, kpdCode: null }] }))).toEqual([]);
    expect(checkHrEInvoice(doc({ buyer: { ...doc().buyer, country: 'SI' } })).map((p) => p.code)).toContain('buyer_not_hr');
  });
});
