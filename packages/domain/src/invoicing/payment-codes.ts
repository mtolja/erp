/**
 * Payment barcodes printed on invoices (decided 7 Dec 2026: a payment code on every invoice).
 *
 *  - HUB3 (PDF417) for payers in Croatia: read by every Croatian banking app.
 *    Format "HRVHUB30" from the Croatian Banking Association's 2D barcode recommendation.
 *  - EPC QR ("BCD", EPC069-12) for other payers paying in euro: a SEPA credit transfer.
 * Which code by buyer country is an assumption from the mockups; outside SEPA a bank may not read
 * EPC QR, so IBAN and reference are always printed as text too.
 */
export type PaymentCodeKind = 'hub3' | 'epc';

export interface PaymentCodeInput {
  currency: string;
  /** Amount due as a decimal string, e.g. "1234.50". */
  amount: string;
  payer: { name: string; street: string; city: string };
  payee: { name: string; street: string; city: string; iban: string; bic: string };
  referenceModel: string;
  reference: string;
  description: string;
}

export function paymentCodeKind(buyerCountry: string, currency: string): PaymentCodeKind | null {
  if (currency !== 'EUR') return null;
  return buyerCountry === 'HR' ? 'hub3' : 'epc';
}

/** Characters HUB3 allows; anything else is replaced so banking apps don't reject the code. */
const HUB3_ALLOWED = /[^0-9A-Za-zČčĆćĐđŠšŽž ,.:\-+?'/()]/g;

function hub3Text(value: string, max: number): string {
  // Field limits count characters, not bytes (UTF-8 letters like č are one character).
  return [...value.replace(HUB3_ALLOWED, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('');
}

/** Amount in cents, 15 digits, zero-padded, no separators: 123.55 → 000000000012355. */
function cents15(amount: string): string {
  const [int = '0', frac = ''] = amount.split('.');
  if (amount.startsWith('-')) throw new RangeError('A payment code cannot carry a negative amount');
  const cents = `${int}${(frac + '00').slice(0, 2)}`.replace(/^0+(?=\d)/, '');
  if (cents.length > 15) throw new RangeError('Amount too large for HUB3');
  return cents.padStart(15, '0');
}

/** HUB3 text: 14 fields, each ending in LF (the last one too). */
export function hub3Payload(i: PaymentCodeInput): string {
  const fields = [
    'HRVHUB30',
    i.currency,
    cents15(i.amount),
    hub3Text(i.payer.name, 30),
    hub3Text(i.payer.street, 27),
    hub3Text(i.payer.city, 27),
    hub3Text(i.payee.name, 25),
    hub3Text(i.payee.street, 25),
    hub3Text(i.payee.city, 27),
    i.payee.iban.replace(/\s/g, '').slice(0, 21),
    i.referenceModel.slice(0, 4),
    i.reference.slice(0, 22),
    'COST',
    hub3Text(i.description, 35),
  ];
  return fields.map((f) => `${f}\n`).join('');
}

/**
 * EPC QR text, version 002 (BIC optional), UTF-8. The HR00 reference is not an ISO 11649 "RF"
 * creditor reference, so it goes in the unstructured remittance line with the invoice number.
 */
export function epcPayload(i: PaymentCodeInput): string {
  const amount = Number.parseInt(cents15(i.amount), 10); // integer cents, exact
  const lines = [
    'BCD',
    '002',
    '1',
    'SCT',
    i.payee.bic,
    [...i.payee.name].slice(0, 70).join(''),
    i.payee.iban.replace(/\s/g, ''),
    `EUR${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, '0')}`,
    '',
    '',
    [...`${i.referenceModel} ${i.reference} ${i.description}`].slice(0, 140).join(''),
  ];
  return lines.join('\n');
}
