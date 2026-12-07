export interface CustomerSummary {
  id: string;
  number: string;
  legalName: string;
  country: string;
  oib: string | null;
  vatId: string | null;
  deliveryRoute: 'mer' | 'email' | 'post';
  splitProfile: 'combined' | 'wht_split';
  status: 'active' | 'blocked';
  ready: boolean;
}

export interface CustomerDetail extends CustomerSummary {
  customerType: string;
  taxId: string | null;
  street: string;
  postalCode: string;
  city: string;
  language: string;
  currency: string;
  paymentTermsDays: number;
  receivingBankAccount: { id: string; bank: string; iban: string; label: string } | null;
  splitProfileFrom: string | null;
  documentLayout: 'classic' | 'modern' | 'compact' | null;
  vies: { status: string; checkedAt: string | null; reference: string | null; name: string | null };
  notes: string | null;
  billingAccounts: { id: string; code: string; name: string; status: string }[];
  contacts: { id: string; name: string; email: string | null; phone: string | null; receivesInvoices: boolean }[];
  readiness: { code: string; message: string }[];
  pendingApprovals: { id: string; kind: string; payload: Record<string, unknown>; requestedAt: string }[];
}

export interface SellerBankAccount {
  id: string;
  bank: string;
  bankName: string;
  iban: string;
  bic: string;
  currency: string;
  label: string;
  status: string;
  customersAssigned: number;
}

export const routeLabel = (r: string, L: (hr: string, en: string) => string) =>
  ({ mer: 'MER e-račun', email: L('E-pošta', 'Email'), post: L('Pošta', 'Post') })[r] ?? r;

export const splitLabel = (s: string, L: (hr: string, en: string) => string) =>
  ({ combined: L('Jedan račun', 'One invoice'), wht_split: L('Podjela: usluge + licence (WHT)', 'Split: services + licences (WHT)') })[s] ?? s;

/** Readiness problems in the user's language; falls back to the API's English message. */
export function readinessText(code: string, L: (hr: string, en: string) => string): string | undefined {
  const texts: Record<string, [string, string]> = {
    blocked: ['Kupac je blokiran.', 'The customer is blocked.'],
    no_bank_account: ['Nije dodijeljen naš račun za uplatu (bez njega se račun ne može izdati).', 'No receiving bank account is assigned (invoices cannot be issued without one).'],
    no_billing_account: ['Nema aktivnog obračunskog računa.', 'No active billing account.'],
    no_invoice_email: ['Dostava je e-poštom, a nijedan kontakt ne prima račune.', 'Delivery is by email but no contact receives invoices.'],
    consumer: ['Prodaja građanima (B2C) nije u opsegu; potreban je porezni pregled.', 'Consumer (B2C) sales are out of scope; tax review needed.'],
    country_not_supported: ['Za ovu državu još nema odobrenih poreznih pravila; računi idu na porezni pregled.', 'No approved tax rules for this country yet; invoices go to tax review.'],
    vies_not_valid: ['PDV ID nije potvrđen u VIES-u; za prijenos porezne obveze potreban je taj dokaz.', 'The VAT ID is not confirmed in VIES; reverse charge needs that evidence.'],
    hr_not_mer: ['Hrvatski poslovni kupci moraju primati e-račune putem MER-a.', 'Croatian business customers must receive e-invoices through MER.'],
  };
  const t = texts[code];
  return t ? L(t[0], t[1]) : undefined;
}
