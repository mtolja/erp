import { isEuCountry, isLaunchCountry } from '@erp/domain';

export interface ReadinessProblem {
  code: string;
  message: string;
}

export interface ReadinessInput {
  country: string;
  customerType: string;
  status: string;
  deliveryRoute: string;
  receivingBankAccountId: string | null;
  viesStatus: string;
  invoiceContacts: number;
  activeBillingAccounts: number;
}

/**
 * What still stops this customer from being invoiced (gap review H14: master data must be right
 * before the first run). The invoice run repeats these checks and blocks finalization.
 */
export function customerReadiness(c: ReadinessInput): ReadinessProblem[] {
  const p: ReadinessProblem[] = [];
  if (c.status === 'blocked') p.push({ code: 'blocked', message: 'The customer is blocked' });
  if (!c.receivingBankAccountId) p.push({ code: 'no_bank_account', message: 'No receiving bank account is assigned (spec §4.1 blocks finalization)' });
  if (c.activeBillingAccounts === 0) p.push({ code: 'no_billing_account', message: 'No active billing account' });
  if (c.deliveryRoute === 'email' && c.invoiceContacts === 0) p.push({ code: 'no_invoice_email', message: 'Delivery is by email but no contact receives invoices' });
  if (c.customerType !== 'business') p.push({ code: 'consumer', message: 'Consumer (B2C) sales are not in the launch scope; tax review needed' });
  if (!isLaunchCountry(c.country)) p.push({ code: 'country_not_supported', message: `No approved tax pack for ${c.country} yet; invoices go to tax review` });
  if (isEuCountry(c.country) && c.country !== 'HR' && c.viesStatus !== 'valid') {
    p.push({ code: 'vies_not_valid', message: 'The EU VAT ID has not been confirmed in VIES; reverse charge needs that evidence' });
  }
  if (c.country === 'HR' && c.deliveryRoute !== 'mer') p.push({ code: 'hr_not_mer', message: 'Croatian business customers must receive e-invoices through MER' });
  return p;
}
