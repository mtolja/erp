import { dec } from '@erp/domain';
import type { Column, Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import type { InvoiceDocument } from './invoice-document.js';
import { docLanguage, formatAmount, formatDate, formatMoney, formatQuantity, formatRate, label, unitName, vatCategoryName, type DocLanguage } from './labels.js';

export interface PdfImages {
  /** Logo as a data URL, if the template has one. */
  logo?: string;
  /** Payment barcode as a PNG data URL; absent for currencies without a payment code. */
  paymentCode?: { kind: 'hub3' | 'epc'; dataUrl: string };
}

/** Per-layout measurements. Everything else is shared, so all three print the same content. */
const LAYOUTS = {
  classic: { fontSize: 9, small: 7.5, title: 18, margins: [40, 40, 40, 50] as [number, number, number, number], cellPadding: 4, logoHeight: 44, headerBand: false },
  modern: { fontSize: 9.5, small: 8, title: 20, margins: [48, 36, 48, 56] as [number, number, number, number], cellPadding: 5, logoHeight: 40, headerBand: true },
  compact: { fontSize: 7.5, small: 6.5, title: 14, margins: [28, 28, 28, 40] as [number, number, number, number], cellPadding: 2, logoHeight: 28, headerBand: false },
};

const MUTED = '#545b63';
const RULE = '#d5dadf';
const MM = 72 / 25.4;

/**
 * Builds the pdfmake document for one invoice. Pure: the same snapshot and images always give the
 * same document. Legally required content (parties and their IDs, number, dates, lines, VAT summary,
 * legal texts, payment data) is printed unconditionally; only optional elements follow the template.
 */
export function invoiceDocDefinition(doc: InvoiceDocument, images: PdfImages, opts: { preview: boolean }): TDocumentDefinitions {
  const lang = docLanguage(doc.language);
  const t = doc.template;
  const L = LAYOUTS[t.layout];
  const accent = t.accentColor;
  const money = (v: string) => formatMoney(v, doc.currency, lang);

  const content: Content[] = [
    header(doc, images, lang, L, accent, opts.preview),
    parties(doc, lang, L),
    linesTable(doc, lang, L, accent),
    totals(doc, lang, L, money),
    vatSummary(doc, lang, L),
    ...doc.legalTexts.map((x): Content => ({ text: x.text, margin: [0, 6, 0, 0], bold: true })),
    ...terms(doc, lang, L),
    payment(doc, images, lang, L, money),
  ];

  const footerText = t.footer[lang];
  return {
    pageSize: 'A4',
    pageMargins: L.margins,
    info: {
      title: `${label(doc.documentType, lang)} ${doc.number ?? label('preview', lang)}`,
      author: doc.seller.name,
      subject: doc.buyer.legalName,
      creator: 'ERP',
      producer: 'ERP',
      // A fixed date keeps the file identical for the same snapshot.
      creationDate: new Date(doc.issuedAt ?? `${doc.invoiceDate}T00:00:00Z`),
    },
    defaultStyle: { font: 'Roboto', fontSize: L.fontSize, lineHeight: 1.15, color: '#14161a' },
    watermark: opts.preview ? { text: label('preview', lang), color: '#c0392b', opacity: 0.12, bold: true } : undefined,
    content,
    footer: (page: number, pages: number): Content => ({
      margin: [L.margins[0], 10, L.margins[2], 0],
      columns: [
        { text: footerText, fontSize: L.small, color: MUTED, width: '*' },
        { text: [doc.number, `${label('page', lang)} ${page} ${label('of', lang)} ${pages}`].filter(Boolean).join('  ·  '), fontSize: L.small, color: MUTED, alignment: 'right', width: 'auto' },
      ],
    }),
  };
}

type Layout = (typeof LAYOUTS)[keyof typeof LAYOUTS];

function header(doc: InvoiceDocument, images: PdfImages, lang: DocLanguage, L: Layout, accent: string, preview: boolean): Content {
  const s = doc.seller;
  const fg = L.headerBand ? '#ffffff' : '#14161a';
  const sellerBlock: Column = {
    stack: [
      ...(images.logo ? [{ image: images.logo, fit: [160, L.logoHeight] as [number, number], margin: [0, 0, 0, 6] as [number, number, number, number] }] : []),
      { text: s.name, bold: true, color: fg },
      { text: `${s.street}, ${s.postalCode} ${s.city}, ${s.country}`, color: fg },
      { text: [`${label('oib', lang)} ${s.oib}`, s.vatId ? `  ·  ${label('vatId', lang)} ${s.vatId}` : '', s.email ? `  ·  ${s.email}` : ''].join(''), color: fg },
    ],
    width: '*',
  };
  const titleBlock: Column = {
    stack: [
      { text: label(doc.documentType, lang), fontSize: L.title, bold: true, color: L.headerBand ? '#ffffff' : accent },
      { text: doc.number ?? `(${label('notNumbered', lang)})`, fontSize: L.title * 0.7, color: fg },
      ...(preview ? [{ text: label('previewNote', lang), fontSize: L.small, color: L.headerBand ? '#ffffff' : '#c0392b', margin: [0, 4, 0, 0] as [number, number, number, number] }] : []),
    ],
    alignment: 'right',
    width: 'auto',
  };
  const row: Content = { columns: [sellerBlock, titleBlock], columnGap: 20 };
  if (!L.headerBand) return { stack: [row, rule(L)] };
  // Modern: the header sits on a band in the brand colour.
  return {
    table: { widths: ['*'], body: [[{ ...row, fillColor: accent, margin: [12, 12, 12, 12] } as TableCell]] },
    layout: 'noBorders',
    margin: [0, 0, 0, 14],
  };
}

function rule(L: Layout): Content {
  return { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 595 - L.margins[0] - L.margins[2], y2: 0, lineWidth: 0.6, lineColor: RULE }], margin: [0, 10, 0, 10] };
}

function parties(doc: InvoiceDocument, lang: DocLanguage, L: Layout): Content {
  const b = doc.buyer;
  const ids = [b.oib ? `${label('oib', lang)} ${b.oib}` : null, b.vatId ? `${label('vatId', lang)} ${b.vatId}` : null, b.taxId ? `${label('taxId', lang)} ${b.taxId}` : null].filter(Boolean).join('  ·  ');
  const facts: [string, string][] = [
    [label('invoiceDate', lang), formatDate(doc.invoiceDate, lang)],
    ...(doc.issuedAt ? [[label('issuedAt', lang), formatIssuedAt(doc.issuedAt, lang)] as [string, string]] : []),
    [label('dueDate', lang), formatDate(doc.dueDate, lang)],
    [label('servicePeriod', lang), `${formatDate(doc.servicePeriod.start, lang)} – ${formatDate(doc.servicePeriod.end, lang)}`],
    [label('customerNo', lang), b.number],
  ];
  if (doc.template.show.contractPo) {
    if (doc.contractNumber) facts.push([label('contract', lang), doc.contractNumber]);
    if (doc.poNumber) facts.push([label('po', lang), doc.poNumber]);
  }
  if (doc.billingAccount) facts.push([label('account', lang), `${doc.billingAccount.code} ${doc.billingAccount.name}`]);
  return {
    columns: [
      {
        width: '*',
        stack: [
          { text: label('buyer', lang), color: MUTED, fontSize: L.small },
          { text: b.legalName, bold: true },
          { text: b.street },
          { text: `${b.postalCode} ${b.city}, ${b.country}` },
          { text: ids },
        ],
      },
      {
        width: 'auto',
        table: { body: facts.map(([k, v]) => [{ text: k, color: MUTED }, { text: v, bold: k === label('po', lang) }]) },
        layout: { defaultBorder: false, paddingLeft: () => 0, paddingRight: () => 8, paddingTop: () => 1, paddingBottom: () => 1 },
      },
    ],
    columnGap: 20,
    margin: [0, 0, 0, 12],
  };
}

function linesTable(doc: InvoiceDocument, lang: DocLanguage, L: Layout, accent: string): Content {
  const anyDiscount = doc.lines.some((l) => l.lineDiscountPercent !== null || Number(l.lineDiscountAmount) !== 0);
  const showKpd = doc.template.show.kpd;
  const head = [label('description', lang), label('qty', lang), label('unit', lang), label('unitPrice', lang), ...(anyDiscount ? [label('discount', lang)] : []), label('vat', lang), label('amount', lang)];
  const headerColor = doc.template.layout === 'modern' ? accent : '#eef1f3';
  const headerText = doc.template.layout === 'modern' ? '#ffffff' : '#14161a';
  const body: TableCell[][] = [head.map((h, i) => ({ text: h, bold: true, fillColor: headerColor, color: headerText, alignment: i === 0 ? 'left' : 'right' }))];
  for (const l of doc.lines) {
    const sub = [l.note, showKpd && l.kpdCode ? `${label('kpd', lang)} ${l.kpdCode}` : '', `${label('period', lang)} ${formatDate(l.servicePeriod.start, lang)} – ${formatDate(l.servicePeriod.end, lang)}`].filter(Boolean).join('  ·  ');
    const discount = l.lineDiscountPercent !== null ? formatRate(l.lineDiscountPercent, lang) : Number(l.lineDiscountAmount) !== 0 ? formatAmount(`-${l.lineDiscountAmount}`, lang) : '—';
    body.push([
      { stack: [{ text: l.name }, { text: sub, fontSize: L.small, color: MUTED }] },
      { text: formatQuantity(l.quantity, lang), alignment: 'right' },
      { text: unitName(l.unitCode, lang), alignment: 'right' },
      // Prorated lines show the share of the period that was billed, so the amount adds up.
      { text: Number(l.fraction) !== 1 ? `${formatAmount(l.unitPrice, lang)} × ${formatQuantity(l.fraction, lang)}` : formatAmount(l.unitPrice, lang), alignment: 'right' },
      ...(anyDiscount ? [{ text: discount, alignment: 'right' as const }] : []),
      { text: formatRate(l.vatRate, lang), alignment: 'right' },
      { text: formatAmount(l.netAmount, lang), alignment: 'right' },
    ]);
  }
  return {
    table: { headerRows: 1, dontBreakRows: true, widths: ['*', 'auto', 'auto', 'auto', ...(anyDiscount ? ['auto'] : []), 'auto', 'auto'], body },
    layout: {
      hLineWidth: (i: number) => (i === 0 ? 0 : 0.5),
      vLineWidth: () => 0,
      hLineColor: () => RULE,
      paddingTop: () => L.cellPadding,
      paddingBottom: () => L.cellPadding,
    },
  };
}

function totals(doc: InvoiceDocument, lang: DocLanguage, L: Layout, money: (v: string) => string): Content {
  const rows: [string, string, boolean][] = [];
  if (doc.discounts.length) {
    const linesTotal = doc.lines.reduce((sum, l) => sum.plus(dec(l.netAmount)), dec('0')).toFixed(2);
    rows.push([label('linesTotal', lang), money(linesTotal), false]);
    for (const d of doc.discounts) rows.push([d.label || label('invoiceDiscount', lang), money(`-${d.total}`), false]);
  }
  rows.push([label('net', lang), money(doc.lineNetTotal), false]);
  rows.push([label('vat', lang), money(doc.taxTotal), false]);
  rows.push([label(doc.correctionOf ? 'correctionTotal' : 'total', lang), money(doc.grandTotal), true]);
  return {
    columns: [
      { text: '', width: '*' },
      {
        width: 'auto',
        table: { body: rows.map(([k, v, strong]) => [{ text: k, bold: strong }, { text: v, alignment: 'right', bold: strong, fontSize: strong ? L.fontSize + 2 : L.fontSize }]) },
        layout: { defaultBorder: false, paddingTop: () => 2, paddingBottom: () => 2, paddingLeft: () => 8, paddingRight: () => 0 },
      },
    ],
    margin: [0, 8, 0, 8],
  };
}

function vatSummary(doc: InvoiceDocument, lang: DocLanguage, L: Layout): Content {
  const body: TableCell[][] = [
    [label('category', lang), label('rate', lang), label('taxBase', lang), label('vat', lang)].map((h, i) => ({ text: h, bold: true, fontSize: L.small, alignment: i < 1 ? 'left' : 'right' })),
    ...doc.taxBreakdown.map((b): TableCell[] => [
      { text: `${b.category} · ${vatCategoryName(b.category, lang)}${b.exemptionCode ? ` (${b.exemptionCode})` : ''}`, fontSize: L.small },
      { text: formatRate(b.rate, lang), alignment: 'right', fontSize: L.small },
      { text: formatAmount(b.taxableAmount, lang), alignment: 'right', fontSize: L.small },
      { text: formatAmount(b.taxAmount, lang), alignment: 'right', fontSize: L.small },
    ]),
  ];
  return {
    stack: [
      { text: label('taxSummary', lang), bold: true, fontSize: L.small, margin: [0, 0, 0, 2] },
      { table: { widths: ['*', 'auto', 'auto', 'auto'], body }, layout: 'lightHorizontalLines' },
    ],
    margin: [0, 0, 0, 6],
    unbreakable: true,
  };
}

/** Standard commercial terms print on invoices to foreign customers only (spec §4.5 v2, guess). */
function terms(doc: InvoiceDocument, lang: DocLanguage, L: Layout): Content[] {
  if (!doc.template.show.terms || doc.buyer.country === 'HR') return [];
  return [doc.template.terms.prices[lang], doc.template.terms.wht[lang]].filter((x) => x.trim()).map((text) => ({ text, fontSize: L.small, color: MUTED, margin: [0, 6, 0, 0] }));
}

function payment(doc: InvoiceDocument, images: PdfImages, lang: DocLanguage, L: Layout, money: (v: string) => string): Content {
  if (doc.correctionOf) return correctionBox(doc, lang);
  const bank = doc.sellerBankAccount;
  const ref = doc.paymentReference ? `${doc.paymentReference.model} ${doc.paymentReference.reference}` : `(${label('notNumbered', lang)})`;
  const text: Column = {
    width: '*',
    stack: [
      { text: images.paymentCode ? `${label('scanToPay', lang)} · ${images.paymentCode.kind === 'hub3' ? 'HUB3 (PDF417)' : 'EPC QR (SEPA)'}` : label(doc.paymentReference ? 'noPaymentCode' : 'codeAtIssue', lang), bold: true },
      { text: bank ? `${label('payTo', lang)} ${formatIban(bank.iban)} (${bank.bank}, BIC ${bank.bic})` : '' },
      { text: `${label('reference', lang)}: ${ref}` },
      { text: `${label('amount', lang)}: ${money(doc.grandTotal)}` },
      doc.replaces ? { text: `${label('replaces', lang)} ${doc.replaces.number}. ${label('correctionReason', lang)}: ${doc.replaces.reason}`, margin: [0, 4, 0, 0] } : '',
    ],
  };
  const columns: Column[] = [];
  if (images.paymentCode) {
    // HUB3 is printed 58 mm wide as the recommendation asks; the QR code 30 mm.
    const width = images.paymentCode.kind === 'hub3' ? 58 * MM : 30 * MM;
    columns.push({ image: images.paymentCode.dataUrl, width, margin: [0, 0, 12, 0] });
  }
  columns.push(text);
  return {
    table: { widths: ['*'], body: [[{ columns, margin: [6, 6, 6, 6] } as TableCell]] },
    layout: { hLineColor: () => RULE, vLineColor: () => RULE, hLineWidth: () => 0.6, vLineWidth: () => 0.6 },
    margin: [0, 10, 0, 0],
    unbreakable: true,
  };
}

/** A storno or credit note is not paid: it names the corrected invoice and why, instead of payment details. */
function correctionBox(doc: InvoiceDocument, lang: DocLanguage): Content {
  const lines: Content[] = [
    { text: `${label('corrects', lang)} ${doc.correctionOf!.number} (${formatDate(doc.correctionOf!.issueDate, lang)})`, bold: true },
    doc.correction ? { text: `${label('correctionReason', lang)}: ${doc.correction.reason}` } : '',
    { text: label('correctionNoPayment', lang) },
  ];
  return {
    table: { widths: ['*'], body: [[{ stack: lines, margin: [6, 6, 6, 6] } as TableCell]] },
    layout: { hLineColor: () => RULE, vLineColor: () => RULE, hLineWidth: () => 0.6, vLineWidth: () => 0.6 },
    margin: [0, 10, 0, 0],
    unbreakable: true,
  };
}

function formatIban(iban: string): string {
  return iban.replace(/\s/g, '').replace(/(.{4})/g, '$1 ').trim();
}

function formatIssuedAt(iso: string, lang: DocLanguage): string {
  // Croatian invoices state issue time in local time (Europe/Zagreb).
  const d = new Date(iso);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zagreb', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb' }).format(d);
  return `${formatDate(date, lang)} ${time}`;
}
