import { Inject, Injectable } from '@nestjs/common';
import { checkTaxIdentity, customerDefaults, isEuCountry, normalizeVatId } from '@erp/domain';
import { sql } from 'kysely';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import type { CustomerTable } from '../infra/db/schema.js';
import { customerReadiness, type ReadinessProblem } from './customer-readiness.js';
import type { ContactInput, CreateCustomerInput, UpdateCustomerInput } from './customers.schemas.js';
import { VIES_CLIENT, type ViesClient } from './vies.client.js';
import type { Selectable } from 'kysely';

export type CustomerRow = Selectable<CustomerTable>;

export interface CustomerSummary {
  id: string;
  number: string;
  legalName: string;
  country: string;
  oib: string | null;
  vatId: string | null;
  deliveryRoute: string;
  splitProfile: string;
  status: string;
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
  documentLayout: string | null;
  vies: { status: string; checkedAt: Date | null; reference: string | null; name: string | null };
  notes: string | null;
  billingAccounts: { id: string; code: string; name: string; status: string }[];
  contacts: { id: string; name: string; email: string | null; phone: string | null; receivesInvoices: boolean }[];
  readiness: ReadinessProblem[];
  pendingApprovals: { id: string; kind: string; payload: Record<string, unknown>; requestedAt: Date }[];
}

/**
 * Customer master data (spec §4.1). Tax identifiers are checked per country; the receiving bank
 * account and the invoice split change only through CustomerChangeRequests (maker-checker).
 */
@Injectable()
export class CustomersService {
  constructor(
    private readonly audit: AuditService,
    @Inject(VIES_CLIENT) private readonly vies: ViesClient,
  ) {}

  async list(search?: string): Promise<CustomerSummary[]> {
    const { trx } = ctx();
    let q = trx.selectFrom('customer').selectAll().orderBy('legal_name').limit(1000);
    if (search) {
      const term = `%${search}%`;
      q = q.where((eb) => eb.or([eb('legal_name', 'ilike', term), eb('number', 'ilike', term), eb('oib', 'like', term), eb('vat_id', 'ilike', term)]));
    }
    const rows = await q.execute();
    return Promise.all(rows.map(async (r) => ({ ...summary(r), ready: (await this.readinessFor(r)).length === 0 })));
  }

  async get(id: string): Promise<CustomerDetail> {
    const { trx } = ctx();
    const r = await trx.selectFrom('customer').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) throw new NotFoundError('Customer', id);
    const [accounts, contacts, bank, pending] = await Promise.all([
      trx.selectFrom('billing_account').select(['id', 'code', 'name', 'status']).where('customer_id', '=', id).orderBy('code').execute(),
      trx.selectFrom('customer_contact').select(['id', 'name', 'email', 'phone', 'receives_invoices']).where('customer_id', '=', id).orderBy('name').execute(),
      r.receiving_bank_account_id
        ? trx.selectFrom('seller_bank_account').select(['id', 'bank', 'iban', 'label']).where('id', '=', r.receiving_bank_account_id).executeTakeFirst()
        : Promise.resolve(undefined),
      trx.selectFrom('approval_request').select(['id', 'kind', 'payload', 'requested_at']).where('status', '=', 'pending').where('entity_type', '=', 'customer').where('entity_id', '=', id).execute(),
    ]);
    const readiness = await this.readinessFor(r);
    return {
      ...summary(r),
      ready: readiness.length === 0,
      customerType: r.customer_type,
      taxId: r.tax_id,
      street: r.street,
      postalCode: r.postal_code,
      city: r.city,
      language: r.language,
      currency: r.currency,
      paymentTermsDays: r.payment_terms_days,
      receivingBankAccount: bank ?? null,
      splitProfileFrom: r.split_profile_from,
      documentLayout: r.document_layout,
      vies: { status: r.vies_status, checkedAt: r.vies_checked_at, reference: r.vies_reference, name: r.vies_name },
      notes: r.notes,
      billingAccounts: accounts,
      contacts: contacts.map((c) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, receivesInvoices: c.receives_invoices })),
      readiness,
      pendingApprovals: pending.map((p) => ({ id: p.id, kind: p.kind, payload: p.payload, requestedAt: p.requested_at })),
    };
  }

  async create(input: CreateCustomerInput): Promise<CustomerDetail> {
    const ids = normalizeIds(input);
    this.assertTaxIdentity(input.customerType, input.country, ids);
    const c = ctx();
    await this.assertOibUnique(ids.oib, null);
    const defaults = customerDefaults(input.country);
    const number = await this.nextCustomerNumber();
    const row = await c.trx
      .insertInto('customer')
      .values({
        tenant_id: c.tenantId,
        number,
        legal_name: input.legalName,
        customer_type: input.customerType,
        country: input.country,
        oib: ids.oib,
        vat_id: ids.vatId,
        tax_id: ids.taxId,
        street: input.street,
        postal_code: input.postalCode,
        city: input.city,
        language: input.language ?? defaults.language,
        currency: input.currency,
        payment_terms_days: input.paymentTermsDays,
        delivery_route: input.deliveryRoute ?? defaults.deliveryRoute,
        // The split default for WHT countries is set at creation; later changes need approval.
        split_profile: defaults.splitProfile,
        notes: input.notes,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.addBillingAccount(row.id, { code: input.billingAccountCode ?? number, name: input.legalName }, false);
    for (const contact of input.contacts) await this.addContact(row.id, contact, false);
    await this.audit.record({ action: 'customer.created', entityType: 'customer', entityId: row.id, after: { ...input, number, splitProfile: defaults.splitProfile } });
    return this.get(row.id);
  }

  async update(id: string, input: UpdateCustomerInput): Promise<CustomerDetail> {
    const before = await this.row(id);
    const merged = {
      country: input.country ?? before.country,
      oib: input.oib !== undefined ? input.oib : before.oib,
      vatId: input.vatId !== undefined ? input.vatId : before.vat_id,
      taxId: input.taxId !== undefined ? input.taxId : before.tax_id,
    };
    const ids = normalizeIds(merged);
    this.assertTaxIdentity(before.customer_type, merged.country, ids);
    await this.assertOibUnique(ids.oib, id);
    const vatChanged = ids.vatId !== before.vat_id || merged.country !== before.country;
    const changes: Partial<Record<keyof CustomerRow, unknown>> = {
      legal_name: input.legalName,
      country: input.country,
      oib: ids.oib,
      vat_id: ids.vatId,
      tax_id: ids.taxId,
      street: input.street,
      postal_code: input.postalCode,
      city: input.city,
      language: input.language,
      currency: input.currency,
      payment_terms_days: input.paymentTermsDays,
      delivery_route: input.deliveryRoute,
      notes: input.notes,
      status: input.status,
      // A changed VAT ID needs a fresh VIES check.
      ...(vatChanged ? { vies_status: 'not_checked', vies_checked_at: null, vies_reference: null, vies_name: null } : {}),
    };
    const set = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    await ctx().trx.updateTable('customer').set(set).where('id', '=', id).execute();
    const after = await this.row(id);
    await this.audit.record({ action: 'customer.updated', entityType: 'customer', entityId: id, ...diff(before, after) });
    return this.get(id);
  }

  async addContact(customerId: string, input: ContactInput, audit = true): Promise<void> {
    const c = ctx();
    if (audit) await this.row(customerId);
    const row = await c.trx
      .insertInto('customer_contact')
      .values({ tenant_id: c.tenantId, customer_id: customerId, name: input.name, email: input.email, phone: input.phone, receives_invoices: input.receivesInvoices })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (audit) await this.audit.record({ action: 'customer.contact_added', entityType: 'customer', entityId: customerId, after: { contactId: row.id, ...input } });
  }

  async updateContact(customerId: string, contactId: string, input: ContactInput): Promise<void> {
    const { trx } = ctx();
    const before = await trx.selectFrom('customer_contact').selectAll().where('id', '=', contactId).where('customer_id', '=', customerId).executeTakeFirst();
    if (!before) throw new NotFoundError('Contact', contactId);
    await trx.updateTable('customer_contact').set({ name: input.name, email: input.email, phone: input.phone, receives_invoices: input.receivesInvoices }).where('id', '=', contactId).execute();
    await this.audit.record({ action: 'customer.contact_updated', entityType: 'customer', entityId: customerId, before: { name: before.name, email: before.email, receivesInvoices: before.receives_invoices }, after: input });
  }

  async removeContact(customerId: string, contactId: string): Promise<void> {
    const { trx } = ctx();
    const before = await trx.selectFrom('customer_contact').selectAll().where('id', '=', contactId).where('customer_id', '=', customerId).executeTakeFirst();
    if (!before) throw new NotFoundError('Contact', contactId);
    await trx.deleteFrom('customer_contact').where('id', '=', contactId).execute();
    await this.audit.record({ action: 'customer.contact_removed', entityType: 'customer', entityId: customerId, before: { name: before.name, email: before.email } });
  }

  async addBillingAccount(customerId: string, input: { code: string; name: string }, audit = true): Promise<void> {
    const c = ctx();
    const exists = await c.trx.selectFrom('billing_account').select('id').where('code', '=', input.code).executeTakeFirst();
    if (exists) throw new ConflictError(`Billing account code ${input.code} is already used`, 'duplicate_account_code');
    await c.trx.insertInto('billing_account').values({ tenant_id: c.tenantId, customer_id: customerId, code: input.code, name: input.name }).execute();
    if (audit) await this.audit.record({ action: 'customer.billing_account_added', entityType: 'customer', entityId: customerId, after: input });
  }

  /** Check the EU VAT ID in VIES and keep the result as evidence (gap review H7). */
  async checkVies(customerId: string): Promise<CustomerDetail> {
    const c = ctx();
    const r = await this.row(customerId);
    if (!isEuCountry(r.country) || r.country === 'HR' || !r.vat_id) throw new ValidationError('VIES checks apply to EU customers outside Croatia with a VAT ID');
    const seller = await c.trx.selectFrom('legal_entity').select(['vat_id', 'country']).executeTakeFirstOrThrow();
    const prefix = r.country === 'GR' ? 'EL' : r.country;
    const result = await this.vies.check(prefix, r.vat_id.slice(prefix.length), { countryCode: seller.country, vatNumber: seller.vat_id.replace(/^[A-Z]{2}/, '') });
    await c.trx
      .updateTable('customer')
      .set({ vies_status: result.status, vies_checked_at: result.checkedAt, vies_reference: result.reference, vies_name: result.name })
      .where('id', '=', customerId)
      .execute();
    await this.audit.record({ action: 'customer.vies_checked', entityType: 'customer', entityId: customerId, after: { vatId: r.vat_id, ...result } });
    return this.get(customerId);
  }

  async row(id: string): Promise<CustomerRow> {
    const r = await ctx().trx.selectFrom('customer').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) throw new NotFoundError('Customer', id);
    return r;
  }

  /** Also used by the invoice run, which blocks finalization on any of these. */
  async readinessFor(r: CustomerRow): Promise<ReadinessProblem[]> {
    const { trx } = ctx();
    const counts = await trx
      .selectNoFrom((eb) => [
        eb.selectFrom('customer_contact').select(eb.fn.countAll<string>().as('n')).where('customer_id', '=', r.id).where('receives_invoices', '=', true).as('contacts'),
        eb.selectFrom('billing_account').select(eb.fn.countAll<string>().as('n')).where('customer_id', '=', r.id).where('status', '=', 'active').as('accounts'),
      ])
      .executeTakeFirstOrThrow();
    return customerReadiness({
      country: r.country,
      customerType: r.customer_type,
      status: r.status,
      deliveryRoute: r.delivery_route,
      receivingBankAccountId: r.receiving_bank_account_id,
      viesStatus: r.vies_status,
      invoiceContacts: Number(counts.contacts),
      activeBillingAccounts: Number(counts.accounts),
    });
  }

  private assertTaxIdentity(customerType: string, country: string, ids: { oib: string | null; vatId: string | null; taxId: string | null }): void {
    if (customerType !== 'business') return;
    const problems = checkTaxIdentity({ country, ...ids });
    if (problems.length) throw new ValidationError('The tax identifiers are incomplete or wrong', problems, 'tax_identity');
  }

  private async assertOibUnique(oib: string | null, exceptId: string | null): Promise<void> {
    if (!oib) return;
    let q = ctx().trx.selectFrom('customer').select(['id', 'number', 'legal_name']).where('oib', '=', oib);
    if (exceptId) q = q.where('id', '<>', exceptId);
    const other = await q.executeTakeFirst();
    if (other) throw new ConflictError(`Customer ${other.number} (${other.legal_name}) already has this OIB`, 'duplicate_oib', { customerId: other.id });
  }

  /** K-00001, K-00002 … from a per-tenant counter (row lock keeps them unique). */
  private async nextCustomerNumber(): Promise<string> {
    const c = ctx();
    await c.trx.insertInto('customer_number_counter').values({ tenant_id: c.tenantId }).onConflict((oc) => oc.column('tenant_id').doNothing()).execute();
    const r = await c.trx
      .updateTable('customer_number_counter')
      .set({ last_value: sql`last_value + 1` })
      .where('tenant_id', '=', c.tenantId)
      .returning('last_value')
      .executeTakeFirstOrThrow();
    return `K-${String(r.last_value).padStart(5, '0')}`;
  }
}

function normalizeIds(i: { country: string; oib?: string | null; vatId?: string | null; taxId?: string | null }) {
  return {
    oib: i.oib ? i.oib.replace(/\s/g, '') : null,
    vatId: i.vatId ? normalizeVatId(i.vatId) : i.country === 'HR' && i.oib ? `HR${i.oib.replace(/\s/g, '')}` : null,
    taxId: i.taxId ? i.taxId.trim() : null,
  };
}

function summary(r: CustomerRow): Omit<CustomerSummary, 'ready'> {
  return { id: r.id, number: r.number, legalName: r.legal_name, country: r.country, oib: r.oib, vatId: r.vat_id, deliveryRoute: r.delivery_route, splitProfile: r.split_profile, status: r.status };
}

/** Only the fields that changed, for a readable audit entry. */
function diff(before: CustomerRow, after: CustomerRow): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const key of Object.keys(after) as (keyof CustomerRow)[]) {
    if (key === 'updated_at') continue;
    const x = before[key] instanceof Date ? (before[key] as Date).toISOString() : before[key];
    const y = after[key] instanceof Date ? (after[key] as Date).toISOString() : after[key];
    if (x !== y) {
      b[key] = x;
      a[key] = y;
    }
  }
  return { before: b, after: a };
}
