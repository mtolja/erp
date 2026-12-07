import { Decimal, dec } from '@erp/domain';
import type { InvoiceDocument } from '../invoice-document.js';
import { el, serialize, type XmlNode } from './xml.js';

/**
 * Croatian e-invoice: UBL 2.1 under the Croatian CIUS 2025 with HR extensions (EN 16931 compliant).
 *
 * Sources: Ministry of Finance "Specification of the basic use of eInvoices with extensions"
 * (via MER's manual, Sept 2025), Tax Administration Q&A, and published example documents.
 * Values marked GUESS still have to pass MER's demo validator (PR 13) before go-live.
 *
 * Mapping choices that keep the numbers exact:
 *  - Line net (BT-131) is our line net amount (after the line discount). The line discount is a
 *    line allowance (BG-27); invoice-level discounts are document allowances (BG-20) per VAT category.
 *  - Prorated lines: the net price (BT-146) is gross ÷ quantity with enough decimals that
 *    quantity × price rounds back to the gross amount; the explanation goes in the item description.
 */
export const HR_CUSTOMIZATION_ID = 'urn:cen.eu:en16931:2017#compliant#urn:mfin.gov.hr:cius-2025:1.0#conformant#urn:mfin.gov.hr:ext-2025:1.0';

const NS = {
  invoice: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
  creditNote: 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2',
  cac: 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
  cbc: 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
  ext: 'urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2',
  hrextac: 'urn:mfin.gov.hr:schema:xsd:HRExtensionAggregateComponents-1',
};

/** EAS code for the Croatian OIB as an electronic address (examples: schemeID="9934"). */
const OIB_SCHEME = '9934';

/**
 * Croatian business process (BT-23). P2 = periodic invoicing based on a contract (our invoice runs),
 * P9 = credit notes and negative invoices, P10 = corrective invoice (storno). GUESS for P2: confirm
 * with the tax adviser; P9/P10 follow the Tax Administration's process description.
 */
export const PROCESS_CODES = { invoice: 'P2', credit_note: 'P9', storno: 'P10' } as const;

/** UNTDID 1001 document types: invoice, credit note, corrective invoice (storno, decided 7 Dec). */
export const TYPE_CODES = { invoice: '380', credit_note: '381', storno: '384' } as const;

export interface UblOptions {
  /** The issued PDF, embedded so the buyer sees exactly what we printed (BG-24). */
  pdf?: { bytes: Buffer; fileName: string };
}

export function invoiceUbl(doc: InvoiceDocument, opts: UblOptions = {}): string {
  if (!doc.number) throw new Error('UBL is generated for issued invoices only (no number yet)');
  const credit = doc.documentType === 'credit_note';
  const cur = doc.currency;
  const amount = (name: string, value: string) => el(name, money(value), { currencyID: cur });

  const children = [
    hrExtension(doc),
    el('cbc:CustomizationID', HR_CUSTOMIZATION_ID),
    el('cbc:ProfileID', PROCESS_CODES[doc.documentType]),
    el('cbc:ID', doc.number),
    el('cbc:IssueDate', doc.invoiceDate),
    el('cbc:IssueTime', zagrebTime(doc.issuedAt)),
    credit ? null : el('cbc:DueDate', doc.dueDate),
    el(credit ? 'cbc:CreditNoteTypeCode' : 'cbc:InvoiceTypeCode', TYPE_CODES[doc.documentType]),
    ...doc.legalTexts.map((t) => el('cbc:Note', t.text)),
    el('cbc:DocumentCurrencyCode', cur),
    el('cbc:BuyerReference', doc.poNumber ?? doc.buyer.number),
    el('cac:InvoicePeriod', [el('cbc:StartDate', doc.servicePeriod.start), el('cbc:EndDate', doc.servicePeriod.end)]),
    doc.poNumber ? el('cac:OrderReference', [el('cbc:ID', doc.poNumber)]) : null,
    doc.correctionOf ? el('cac:BillingReference', [el('cac:InvoiceDocumentReference', [el('cbc:ID', doc.correctionOf.number), el('cbc:IssueDate', doc.correctionOf.issueDate)])]) : null,
    doc.contractNumber ? el('cac:ContractDocumentReference', [el('cbc:ID', doc.contractNumber)]) : null,
    opts.pdf ? el('cac:AdditionalDocumentReference', [el('cbc:ID', doc.number), el('cbc:DocumentDescription', 'PDF'), el('cac:Attachment', [el('cbc:EmbeddedDocumentBinaryObject', opts.pdf.bytes.toString('base64'), { mimeCode: 'application/pdf', filename: opts.pdf.fileName })])]) : null,
    supplier(doc),
    customer(doc),
    paymentMeans(doc),
    ...documentAllowances(doc).map((a) =>
      el('cac:AllowanceCharge', [el('cbc:ChargeIndicator', 'false'), el('cbc:AllowanceChargeReason', a.reason), amount('cbc:Amount', a.amount), taxCategory('cac:TaxCategory', a.category, a.rate, null)]),
    ),
    el('cac:TaxTotal', [
      amount('cbc:TaxAmount', doc.taxTotal),
      ...doc.taxBreakdown.map((b) =>
        el('cac:TaxSubtotal', [amount('cbc:TaxableAmount', b.taxableAmount), amount('cbc:TaxAmount', b.taxAmount), taxCategory('cac:TaxCategory', b.category, b.rate, exemptionReason(doc, b.category), b.exemptionCode)]),
      ),
    ]),
    monetaryTotal(doc),
    ...doc.lines.map((l) => line(doc, l, credit)),
  ];

  const root = el(credit ? 'CreditNote' : 'Invoice', children, {
    xmlns: credit ? NS.creditNote : NS.invoice,
    'xmlns:cac': NS.cac,
    'xmlns:cbc': NS.cbc,
    'xmlns:ext': NS.ext,
    'xmlns:hrextac': NS.hrextac,
  });
  return serialize(root as XmlNode);
}

/**
 * HR extension (HRFISK20Data): the Croatian VAT breakdown with HR category names and the amount
 * outside the scope of VAT. Written for every document so MER reads the same figures. GUESS:
 * whether it is required when everything is standard-rated; the MER validator decides.
 */
function hrExtension(doc: InvoiceDocument): XmlNode | null {
  const cur = doc.currency;
  const outOfScope = doc.taxBreakdown.filter((b) => b.category === 'O').reduce((s, b) => s.plus(dec(b.taxableAmount)), new Decimal(0));
  const inScope = dec(doc.lineNetTotal).minus(outOfScope);
  return el('ext:UBLExtensions', [
    el('ext:UBLExtension', [
      el('ext:ExtensionContent', [
        el('hrextac:HRFISK20Data', [
          el('hrextac:HRTaxTotal', [
            el('cbc:TaxAmount', money(doc.taxTotal), { currencyID: cur }),
            ...doc.taxBreakdown.map((b) =>
              el('hrextac:HRTaxSubtotal', [
                el('cbc:TaxableAmount', money(b.taxableAmount), { currencyID: cur }),
                el('cbc:TaxAmount', money(b.taxAmount), { currencyID: cur }),
                el('hrextac:HRTaxCategory', [
                  el('cbc:ID', b.category),
                  el('cbc:Name', hrCategoryName(b.category, b.rate)),
                  el('cbc:Percent', percent(b.rate)),
                  el('cbc:TaxExemptionReason', exemptionReason(doc, b.category)),
                  el('hrextac:HRTaxScheme', [el('cbc:ID', 'VAT')]),
                ]),
              ]),
            ),
          ]),
          el('hrextac:HRLegalMonetaryTotal', [el('cbc:TaxExclusiveAmount', inScope.toFixed(2), { currencyID: cur }), el('hrextac:OutOfScopeOfVATAmount', outOfScope.toFixed(2), { currencyID: cur })]),
        ]),
      ]),
    ]),
  ]);
}

function party(name: string, p: { oib: string | null; vatId: string | null; street: string; postalCode: string; city: string; country: string }, extra: (XmlNode | null)[] = []) {
  return el('cac:Party', [
    p.oib ? el('cbc:EndpointID', p.oib, { schemeID: OIB_SCHEME }) : null,
    p.oib ? el('cac:PartyIdentification', [el('cbc:ID', `${OIB_SCHEME}:${p.oib}`)]) : null,
    el('cac:PartyName', [el('cbc:Name', name)]),
    el('cac:PostalAddress', [el('cbc:StreetName', p.street), el('cbc:CityName', p.city), el('cbc:PostalZone', p.postalCode), el('cac:Country', [el('cbc:IdentificationCode', p.country)])]),
    p.vatId ? el('cac:PartyTaxScheme', [el('cbc:CompanyID', p.vatId), el('cac:TaxScheme', [el('cbc:ID', 'VAT')])]) : null,
    el('cac:PartyLegalEntity', [el('cbc:RegistrationName', name), p.oib ? el('cbc:CompanyID', p.oib) : null]),
    ...extra,
  ]);
}

function supplier(doc: InvoiceDocument) {
  const s = doc.seller;
  return el('cac:AccountingSupplierParty', [
    party(s.name, { oib: s.oib, vatId: s.vatId, street: s.street, postalCode: s.postalCode, city: s.city, country: s.country }, [s.email ? el('cac:Contact', [el('cbc:ElectronicMail', s.email)]) : null]),
    // HR-BT-5 / HR-BT-4: the operator's OIB and designation (HR-BR-9 requires the OIB).
    doc.operator ? el('cac:SellerContact', [el('cbc:ID', doc.operator.oib), el('cbc:Name', doc.operator.name)]) : null,
  ]);
}

function customer(doc: InvoiceDocument) {
  const b = doc.buyer;
  // BR-O-2: on an out-of-scope invoice the buyer's VAT ID is left out.
  const outOfScopeOnly = doc.taxBreakdown.length > 0 && doc.taxBreakdown.every((x) => x.category === 'O');
  return el('cac:AccountingCustomerParty', [party(b.legalName, { oib: b.oib, vatId: outOfScopeOnly ? null : b.vatId, street: b.street, postalCode: b.postalCode, city: b.city, country: b.country })]);
}

/** BG-16: SEPA credit transfer to our account with the HR00 reference. */
function paymentMeans(doc: InvoiceDocument) {
  if (!doc.sellerBankAccount || doc.documentType !== 'invoice') return null;
  const bank = doc.sellerBankAccount;
  return el('cac:PaymentMeans', [
    el('cbc:PaymentMeansCode', '58'),
    el('cbc:InstructionNote', `Plaćanje po računu ${doc.number}`),
    doc.paymentReference ? el('cbc:PaymentID', `${doc.paymentReference.model} ${doc.paymentReference.reference}`) : null,
    el('cac:PayeeFinancialAccount', [el('cbc:ID', bank.iban.replace(/\s/g, '')), el('cac:FinancialInstitutionBranch', [el('cbc:ID', bank.bic)])]),
  ]);
}

/** Invoice-level discounts, summed per VAT category and rate, from each line's share. */
function documentAllowances(doc: InvoiceDocument): { reason: string; amount: string; category: string; rate: string | null }[] {
  const groups = new Map<string, { category: string; rate: string | null; amount: Decimal }>();
  for (const l of doc.lines) {
    const d = dec(l.invoiceDiscount ?? '0');
    if (d.isZero()) continue;
    const key = `${l.vatCategory}|${l.vatRate}`;
    const g = groups.get(key) ?? { category: l.vatCategory ?? 'O', rate: l.vatRate, amount: new Decimal(0) };
    g.amount = g.amount.plus(d);
    groups.set(key, g);
  }
  const reason = doc.discounts.map((d) => d.label).join('; ') || 'Popust';
  return [...groups.values()].map((g) => ({ reason, amount: g.amount.toFixed(2), category: g.category, rate: g.rate }));
}

function monetaryTotal(doc: InvoiceDocument) {
  const cur = doc.currency;
  const lineTotal = doc.lines.reduce((s, l) => s.plus(dec(l.netAmount)), new Decimal(0));
  const allowances = doc.lines.reduce((s, l) => s.plus(dec(l.invoiceDiscount ?? '0')), new Decimal(0));
  return el('cac:LegalMonetaryTotal', [
    el('cbc:LineExtensionAmount', lineTotal.toFixed(2), { currencyID: cur }),
    el('cbc:TaxExclusiveAmount', money(doc.lineNetTotal), { currencyID: cur }),
    el('cbc:TaxInclusiveAmount', money(doc.grandTotal), { currencyID: cur }),
    allowances.isZero() ? null : el('cbc:AllowanceTotalAmount', allowances.toFixed(2), { currencyID: cur }),
    el('cbc:PayableAmount', money(doc.grandTotal), { currencyID: cur }),
  ]);
}

function line(doc: InvoiceDocument, l: InvoiceDocument['lines'][number], credit: boolean) {
  const cur = doc.currency;
  const lineDiscount = dec(l.lineDiscountAmount);
  const description = [l.note, l.explanation].filter(Boolean).join(' · ');
  return el(credit ? 'cac:CreditNoteLine' : 'cac:InvoiceLine', [
    el('cbc:ID', l.position),
    el(credit ? 'cbc:CreditedQuantity' : 'cbc:InvoicedQuantity', quantity(l.quantity), { unitCode: l.unitCode }),
    el('cbc:LineExtensionAmount', money(l.netAmount), { currencyID: cur }),
    el('cac:InvoicePeriod', [el('cbc:StartDate', l.servicePeriod.start), el('cbc:EndDate', l.servicePeriod.end)]),
    lineDiscount.isZero()
      ? null
      : el('cac:AllowanceCharge', [
          el('cbc:ChargeIndicator', 'false'),
          el('cbc:AllowanceChargeReason', 'Popust'),
          l.lineDiscountPercent ? el('cbc:MultiplierFactorNumeric', percent(l.lineDiscountPercent)) : null,
          el('cbc:Amount', lineDiscount.toFixed(2), { currencyID: cur }),
          el('cbc:BaseAmount', money(l.grossAmount), { currencyID: cur }),
        ]),
    el('cac:Item', [
      el('cbc:Description', description),
      el('cbc:Name', l.name),
      el('cac:SellersItemIdentification', [el('cbc:ID', l.itemCode)]),
      // Spec §4.8 v2: credit-note lines carry no KPD (Tax Administration Q&A).
      !credit && l.kpdCode ? el('cac:CommodityClassification', [el('cbc:ItemClassificationCode', l.kpdCode, { listID: 'CG' })]) : null,
      taxCategory('cac:ClassifiedTaxCategory', l.vatCategory ?? 'O', l.vatRate, null),
    ]),
    el('cac:Price', [el('cbc:PriceAmount', netPrice(l.grossAmount, l.quantity), { currencyID: cur }), el('cbc:BaseQuantity', '1', { unitCode: l.unitCode })]),
  ]);
}

function taxCategory(name: string, category: string, rate: string | null, reason: string | null, reasonCode?: string | null) {
  return el(name, [
    el('cbc:ID', category),
    el('cbc:Name', hrCategoryName(category, rate)),
    el('cbc:Percent', percent(rate)),
    category === 'S' ? null : el('cbc:TaxExemptionReasonCode', reasonCode ?? null),
    category === 'S' ? null : el('cbc:TaxExemptionReason', reason),
    el('cac:TaxScheme', [el('cbc:ID', 'VAT')]),
  ]);
}

/** HR category names as in the Croatian examples (HR:PDV25). Other categories have no confirmed name yet. */
function hrCategoryName(category: string, rate: string | null): string | null {
  if (category === 'S' && rate !== null) return `HR:PDV${dec(rate).toFixed(0)}`;
  return null;
}

/** BT-120: the legal text printed on the invoice explains the exemption. */
function exemptionReason(doc: InvoiceDocument, category: string): string | null {
  if (category === 'S') return null;
  return doc.legalTexts.map((t) => t.text).join(' ') || null;
}

/**
 * Net price so that quantity × price rounds to the line's gross amount. Usually exact with
 * 2-6 decimals; a prorated price like 450 × 16/30 needs more, so decimals grow until it fits.
 */
export function netPrice(gross: string, qty: string): string {
  const g = dec(gross);
  const q = dec(qty);
  if (q.isZero()) return '0.00';
  for (let places = 2; places <= 10; places++) {
    const p = g.dividedBy(q).toDecimalPlaces(places, Decimal.ROUND_HALF_UP);
    if (q.times(p).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).equals(g)) return p.toFixed(Math.max(2, places)).replace(/(\.\d\d\d*?)0+$/, '$1');
  }
  throw new RangeError(`No price with up to 10 decimals gives ${gross} for quantity ${qty}`);
}

function money(v: string): string {
  return dec(v).toFixed(2);
}

function percent(v: string | null): string {
  return dec(v ?? '0').toFixed(2);
}

function quantity(v: string): string {
  return dec(v).toFixed();
}

/** HR-BT-2: issue time hh:mm:ss in Croatian local time. */
function zagrebTime(issuedAt: string | null | undefined): string | null {
  if (!issuedAt) return null;
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zagreb', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(issuedAt));
}
