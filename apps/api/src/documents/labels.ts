/**
 * Printed wording for invoices, per language. HR and EN at launch. Another language falls back
 * to English here; legal texts never fall back (they arrive already checked on the invoice).
 */
export type DocLanguage = 'hr' | 'en';

const LABELS = {
  invoice: { hr: 'RAČUN', en: 'INVOICE' },
  credit_note: { hr: 'ODOBRENJE', en: 'CREDIT NOTE' },
  storno: { hr: 'STORNO RAČUNA', en: 'CANCELLATION INVOICE' },
  preview: { hr: 'NACRT', en: 'PREVIEW' },
  previewNote: { hr: 'Nacrt — nije izdani račun i nema pravni učinak.', en: 'Preview — not an issued invoice and has no legal effect.' },
  notNumbered: { hr: 'bez broja', en: 'not numbered' },
  seller: { hr: 'Izdavatelj', en: 'Seller' },
  buyer: { hr: 'Kupac', en: 'Bill to' },
  oib: { hr: 'OIB', en: 'OIB' },
  vatId: { hr: 'PDV ID', en: 'VAT ID' },
  taxId: { hr: 'Porezni broj', en: 'Tax ID' },
  customerNo: { hr: 'Šifra kupca', en: 'Customer no.' },
  invoiceDate: { hr: 'Datum računa', en: 'Invoice date' },
  issuedAt: { hr: 'Datum i vrijeme izdavanja', en: 'Issued at' },
  dueDate: { hr: 'Dospijeće', en: 'Due date' },
  servicePeriod: { hr: 'Razdoblje usluge', en: 'Service period' },
  contract: { hr: 'Ugovor', en: 'Contract' },
  po: { hr: 'Narudžbenica', en: 'Purchase order' },
  account: { hr: 'Korisnički račun', en: 'Billing account' },
  description: { hr: 'Opis', en: 'Description' },
  qty: { hr: 'Kol.', en: 'Qty' },
  unit: { hr: 'Jed.', en: 'Unit' },
  unitPrice: { hr: 'Cijena', en: 'Unit price' },
  discount: { hr: 'Popust', en: 'Discount' },
  vat: { hr: 'PDV', en: 'VAT' },
  amount: { hr: 'Iznos', en: 'Amount' },
  kpd: { hr: 'KPD', en: 'KPD' },
  period: { hr: 'razdoblje', en: 'period' },
  linesTotal: { hr: 'Zbroj stavki', en: 'Lines total' },
  invoiceDiscount: { hr: 'Popust na račun', en: 'Invoice discount' },
  net: { hr: 'Osnovica', en: 'Net' },
  taxBase: { hr: 'Osnovica', en: 'Taxable amount' },
  total: { hr: 'Za platiti', en: 'Total due' },
  correctionTotal: { hr: 'Ukupno ispravak', en: 'Total correction' },
  taxSummary: { hr: 'Rekapitulacija PDV-a', en: 'VAT summary' },
  category: { hr: 'Kategorija', en: 'Category' },
  rate: { hr: 'Stopa', en: 'Rate' },
  scanToPay: { hr: 'Platite skeniranjem', en: 'Scan to pay' },
  payTo: { hr: 'Plaćanje na IBAN', en: 'Pay to IBAN' },
  reference: { hr: 'Poziv na broj', en: 'Payment reference' },
  codeAtIssue: { hr: 'Kod za plaćanje ispisuje se na izdanom računu.', en: 'The payment code is printed on the issued invoice.' },
  noPaymentCode: { hr: 'Kod za plaćanje nije dostupan za ovu valutu.', en: 'No payment code for this currency.' },
  corrects: { hr: 'Ispravlja račun', en: 'Corrects invoice' },
  replaces: { hr: 'Zamjenjuje račun', en: 'Replaces invoice' },
  correctionReason: { hr: 'Razlog', en: 'Reason' },
  correctionNoPayment: { hr: 'Iznos umanjuje dugovanje po izvornom računu; ništa se ne plaća po ovom dokumentu.', en: 'The amount reduces what is owed on the original invoice; nothing is payable on this document.' },
  page: { hr: 'Stranica', en: 'Page' },
  of: { hr: 'od', en: 'of' },
  documentHash: { hr: 'Hash snimke', en: 'Snapshot hash' },
  template: { hr: 'Predložak', en: 'Template' },
  defaults: { hr: 'zadani', en: 'default' },
} as const;

export type LabelKey = keyof typeof LABELS;

export function docLanguage(language: string): DocLanguage {
  return language === 'hr' ? 'hr' : 'en';
}

export function label(key: LabelKey, lang: DocLanguage): string {
  return LABELS[key][lang];
}

/** VAT category names as printed in the VAT summary. */
export function vatCategoryName(category: string, lang: DocLanguage): string {
  const names: Record<string, { hr: string; en: string }> = {
    S: { hr: 'Standardna stopa', en: 'Standard rate' },
    AE: { hr: 'Prijenos porezne obveze', en: 'Reverse charge' },
    E: { hr: 'Oslobođeno', en: 'Exempt' },
    Z: { hr: 'Nulta stopa', en: 'Zero rated' },
    O: { hr: 'Izvan sustava PDV-a', en: 'Outside the scope of VAT' },
  };
  return names[category]?.[lang] ?? category;
}

/** Croatian style uses comma decimals and dot thousands; English the reverse. Input is an exact decimal string; no rounding. */
export function formatAmount(value: string, lang: DocLanguage, places = 2): string {
  const neg = value.startsWith('-');
  const [int = '0', frac = ''] = value.replace('-', '').split('.');
  // Never cut digits: a unit price of 0.0125 prints all four decimals.
  const shown = Math.max(places, frac.replace(/0+$/, '').length);
  const fixed = (frac + '0'.repeat(shown)).slice(0, shown);
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, lang === 'hr' ? '.' : ',');
  return `${neg ? '-' : ''}${grouped}${shown > 0 ? (lang === 'hr' ? ',' : '.') + fixed : ''}`;
}

export function formatMoney(value: string, currency: string, lang: DocLanguage): string {
  return `${formatAmount(value, lang)} ${currency}`;
}

/** Quantities keep their meaningful decimals (2.5 seats, 1200 minutes), without trailing zeros. */
export function formatQuantity(value: string, lang: DocLanguage): string {
  const [int = '0', frac = ''] = value.split('.');
  const f = frac.replace(/0+$/, '');
  return formatAmount(f ? `${int}.${f}` : int, lang, f.length);
}

export function formatDate(iso: string, lang: DocLanguage): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return lang === 'hr' ? `${d}.${m}.${y}.` : `${d}/${m}/${y}`;
}

/** UN/ECE Rec. 20 unit codes used by the catalogue, printed as words; unknown codes print as is. */
export function unitName(code: string, lang: DocLanguage): string {
  const names: Record<string, { hr: string; en: string }> = {
    C62: { hr: 'kom', en: 'pcs' },
    H87: { hr: 'kom', en: 'pcs' },
    MON: { hr: 'mj.', en: 'month' },
    ANN: { hr: 'god.', en: 'year' },
    DAY: { hr: 'dan', en: 'day' },
    HUR: { hr: 'h', en: 'h' },
    MIN: { hr: 'min', en: 'min' },
    SEC: { hr: 's', en: 's' },
    GB: { hr: 'GB', en: 'GB' },
    E48: { hr: 'usluga', en: 'service' },
  };
  return names[code]?.[lang] ?? code;
}

/** "25.0000" → "25 %" (HR) / "25%" (EN). */
export function formatRate(rate: string | null, lang: DocLanguage): string {
  if (rate === null) return '—';
  return `${formatQuantity(rate, lang)}${lang === 'hr' ? ' %' : '%'}`;
}
