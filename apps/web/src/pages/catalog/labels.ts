type L = (hr: string, en: string) => string;

export const chargeTypeLabel = (t: string, L: L) =>
  ({ recurring: L('Ponavljajuća', 'Recurring'), one_time: L('Jednokratna', 'One-time'), usage: L('Potrošnja', 'Usage') })[t] ?? t;

export const whtTypeLabel = (t: string, L: L) => ({ licence: L('Licenca (WHT)', 'Licence (WHT)'), service: L('Usluga', 'Service') })[t] ?? t;

export const statusLabel = (t: string, L: L) =>
  ({ draft: L('Nacrt', 'Draft'), active: L('Aktivna', 'Active'), retired: L('Povučena', 'Retired') })[t] ?? t;
