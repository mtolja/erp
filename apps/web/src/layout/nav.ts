export interface NavItem {
  path: string;
  hr: string;
  en: string;
}
export interface NavGroup {
  hr: string;
  en: string;
  items: NavItem[];
}

/** Phase 1 navigation, following the mockups; Phase 2+ screens are added when built. */
export const NAV: NavGroup[] = [
  { hr: 'Pregled', en: 'Overview', items: [
      { path: '/', hr: 'Nadzorna ploča', en: 'Dashboard' },
      { path: '/approvals', hr: 'Odobrenja', en: 'Approvals' },
    ] },
  {
    hr: 'Prodaja i naplata',
    en: 'Order to cash',
    items: [
      { path: '/customers', hr: 'Kupci', en: 'Customers' },
      { path: '/catalog', hr: 'Katalog i cjenik', en: 'Catalog and pricing' },
      { path: '/usage', hr: 'Potrošnja', en: 'Usage' },
      { path: '/runs', hr: 'Obračuni', en: 'Invoice runs' },
      { path: '/invoices', hr: 'Računi', en: 'Invoices' },
      { path: '/delivery', hr: 'Dostava', en: 'Delivery' },
      { path: '/ar', hr: 'Potraživanja', en: 'Receivables' },
    ],
  },
  { hr: 'e-Račun', en: 'e-Invoice', items: [{ path: '/mer', hr: 'MER izlaz / ulaz', en: 'MER out / in' }] },
  { hr: 'Obveze', en: 'Payables', items: [
      { path: '/ap', hr: 'Ulazni računi', en: 'Supplier invoices' },
      { path: '/suppliers', hr: 'Dobavljači', en: 'Suppliers' },
    ] },
  { hr: 'Riznica', en: 'Treasury', items: [{ path: '/payments', hr: 'Plaćanja', en: 'Payments' }] },
  {
    hr: 'Porezi i usklađenost',
    en: 'Tax and compliance',
    items: [
      { path: '/tax', hr: 'Porezi', en: 'Tax' },
      { path: '/compliance', hr: 'Kalendar i zaključak', en: 'Calendar and close' },
    ],
  },
  {
    hr: 'Sustav',
    en: 'System',
    items: [
      { path: '/settings', hr: 'Postavke', en: 'Settings' },
      { path: '/templates', hr: 'Predlošci dokumenata', en: 'Document templates' },
      { path: '/email-settings', hr: 'E-pošta', en: 'Email' },
    ],
  },
];
