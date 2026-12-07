import { ownerQuery } from './db.js';

/**
 * Billing fixtures inserted directly as the schema owner, for suites that test invoicing rather
 * than the setup screens (those have their own suites with the approval flows).
 */
export interface BillingFixture {
  tenantId: string;
  bankAccountId: string;
  item: Record<string, string>;
}

export async function seedItem(f: BillingFixture, code: string, chargeType: string, wht: string, price: string, period: string | null, names: Record<string, string>, kpd: string | null): Promise<void> {
  const [row] = await ownerQuery<{ id: string }>(
    `INSERT INTO catalog_item (tenant_id, code, charge_type, unit_code, service_class, supply_type, wht_type, grouping_category, status, active_from)
     VALUES ($1, $2, $3, 'C62', 'saas_subscription', 'own_service', $4, 'x', 'active', '2026-01-01') RETURNING id`,
    [f.tenantId, code, chargeType, wht],
  );
  f.item[code] = row!.id;
  for (const [lang, name] of Object.entries(names)) await ownerQuery(`INSERT INTO catalog_item_translation (item_id, tenant_id, lang, name) VALUES ($1, $2, $3, $4)`, [row!.id, f.tenantId, lang, name]);
  await ownerQuery(`INSERT INTO price_version (tenant_id, item_id, currency, unit_price, billing_period, valid_from) VALUES ($1, $2, 'EUR', $3, $4, '2026-01-01')`, [f.tenantId, row!.id, price, period]);
  if (kpd) await ownerQuery(`INSERT INTO kpd_mapping (tenant_id, item_id, kpd_code, valid_from, source) VALUES ($1, $2, $3, '2026-01-01', 'test')`, [f.tenantId, row!.id, kpd]);
}

/** Customer with a receiving bank account, an invoice contact and an active contract. */
export async function customerWithContract(f: BillingFixture, c: { name: string; country: string; oib?: string; vatId?: string; taxId?: string; lang: string; route: string; split: string; vies?: string; number: string; lines: [string, string][]; charges?: [string, string][]; discounts?: [string, string, string][] }): Promise<string> {
  const [cust] = await ownerQuery<{ id: string }>(
    `INSERT INTO customer (tenant_id, number, legal_name, country, oib, vat_id, tax_id, street, postal_code, city, language, delivery_route, split_profile, vies_status, receiving_bank_account_id, payment_terms_days)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'Ulica 1', '10000', 'Grad', $8, $9, $10, $11, $12, 15) RETURNING id`,
    [f.tenantId, `K-${c.number}`, c.name, c.country, c.oib ?? null, c.vatId ?? null, c.taxId ?? null, c.lang, c.route, c.split, c.vies ?? 'not_checked', f.bankAccountId],
  );
  const [acc] = await ownerQuery<{ id: string }>(`INSERT INTO billing_account (tenant_id, customer_id, code, name) VALUES ($1, $2, $3, 'Main') RETURNING id`, [f.tenantId, cust!.id, `BA-${c.number}`]);
  await ownerQuery(`INSERT INTO customer_contact (tenant_id, customer_id, name, email, receives_invoices) VALUES ($1, $2, 'AP', 'ap@example.com', true)`, [f.tenantId, cust!.id]);
  const [appr] = await ownerQuery<{ id: string }>(`SELECT id FROM approval_request LIMIT 1`);
  const [k] = await ownerQuery<{ id: string }>(
    `INSERT INTO contract (tenant_id, customer_id, billing_account_id, number, start_date, status, approval_id, po_number, po_valid_to) VALUES ($1, $2, $3, $4, '2026-01-01', 'active', $5, 'PO-1', '2026-10-31') RETURNING id`,
    [f.tenantId, cust!.id, acc!.id, c.number, appr!.id],
  );
  for (const [code, qty] of c.lines) await ownerQuery(`INSERT INTO contract_line (tenant_id, contract_id, item_id, quantity, start_date) VALUES ($1, $2, $3, $4, '2026-01-01')`, [f.tenantId, k!.id, f.item[code], qty]);
  for (const [code, date] of c.charges ?? []) await ownerQuery(`INSERT INTO one_time_charge (tenant_id, contract_id, item_id, quantity, charge_date) VALUES ($1, $2, $3, 1, $4)`, [f.tenantId, k!.id, f.item[code], date]);
  for (const [kind, value, target] of c.discounts ?? []) await ownerQuery(`INSERT INTO contract_discount (tenant_id, contract_id, kind, value, applies_to, valid_from, label) VALUES ($1, $2, $3, $4, $5, '2026-01-01', 'Loyalty')`, [f.tenantId, k!.id, kind, value, target]);
  return cust!.id;
}

