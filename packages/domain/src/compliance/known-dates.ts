/**
 * Regulatory dates the platform knows about (spec §4.5 compliance calendar; gap review L6). They
 * are added to each tenant's calendar once, by key, and people mark them done there.
 * Notes that say "Guess" are to be confirmed with the tax adviser.
 */
export interface KnownDate {
  key: string;
  dueOn: string;
  category: 'regulatory' | 'tax' | 'mer';
  titleHr: string;
  titleEn: string;
  note: string;
}

export const KNOWN_DATES: KnownDate[] = [
  {
    key: 'kpd-2025-amendments',
    dueOn: '2027-01-01',
    category: 'regulatory',
    titleHr: 'Izmjene KPD 2025 klasifikacije stupaju na snagu',
    titleEn: 'KPD 2025 classification amendments take effect',
    note: 'Check the KPD code of every catalogue item before the first 2027 invoice run.',
  },
  {
    key: 'eu-oss-2027',
    dueOn: '2027-01-01',
    category: 'regulatory',
    titleHr: 'Izmjene EU OSS smjernica',
    titleEn: 'EU OSS guidance changes',
    note: 'Spec §4.5: review the tax rules with the adviser and test a new rule version before this date.',
  },
  {
    key: 'hr-einvoice-non-vat-2027',
    dueOn: '2027-01-01',
    category: 'regulatory',
    titleHr: 'Obveza e-računa za obveznike izvan sustava PDV-a',
    titleEn: 'E-invoice obligation for taxpayers outside the VAT system',
    note: 'More suppliers may start sending e-invoices through MER.',
  },
  {
    key: 'si-b2b-einvoice-2028',
    dueOn: '2028-01-01',
    category: 'regulatory',
    titleHr: 'Slovenija: obveza B2B e-računa',
    titleEn: 'Slovenia: B2B e-invoicing mandate',
    note: 'Guess (gap review L6): confirm the date and what Slovenian customers will need from us.',
  },
];
