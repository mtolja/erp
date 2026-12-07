import { Injectable } from '@nestjs/common';
import { checkClassification } from '@erp/domain';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import type { CreateItemInput, UpdateItemInput } from './catalog.schemas.js';

export interface CatalogItemView {
  id: string;
  code: string;
  chargeType: string;
  unitCode: string;
  serviceClass: string;
  supplyType: string;
  whtType: string;
  groupingCategory: string;
  salesChannel: string | null;
  status: string;
  activeFrom: string | null;
  activeTo: string | null;
  names: Record<string, string>;
}

export interface CatalogItemDetail extends CatalogItemView {
  translations: { lang: string; name: string; description: string | null }[];
  prices: { id: string; priceBook: string; currency: string; unitPrice: string; billingPeriod: string | null; validFrom: string; validTo: string | null; tiers: unknown[] | null; tierMode: string; quantityRounding: string }[];
  kpd: { id: string; kpdCode: string; kpdVersion: string; validFrom: string; validTo: string | null; source: string }[];
  pendingApprovals: { id: string; kind: string; payload: Record<string, unknown>; requestedAt: Date }[];
}

/**
 * Catalogue reads and the edits that need no second person: names, descriptions, grouping and,
 * while an item is still a draft, its classification. Price, KPD, classification of an active
 * item and activation go through CatalogChangeRequests (maker-checker).
 */
@Injectable()
export class CatalogService {
  constructor(private readonly audit: AuditService) {}

  async list(filter: { search?: string; status?: string }): Promise<CatalogItemView[]> {
    const { trx } = ctx();
    let q = trx.selectFrom('catalog_item').selectAll().orderBy('code');
    if (filter.status) q = q.where('status', '=', filter.status as 'draft' | 'active' | 'retired');
    if (filter.search) {
      const term = `%${filter.search}%`;
      q = q.where((eb) =>
        eb.or([
          eb('code', 'ilike', term),
          eb.exists(eb.selectFrom('catalog_item_translation as t').select('t.item_id').whereRef('t.item_id', '=', 'catalog_item.id').where('t.name', 'ilike', term)),
        ]),
      );
    }
    const items = await q.limit(1000).execute();
    const names = items.length
      ? await trx.selectFrom('catalog_item_translation').select(['item_id', 'lang', 'name']).where('item_id', 'in', items.map((i) => i.id)).execute()
      : [];
    return items.map((i) => toView(i, names.filter((n) => n.item_id === i.id)));
  }

  async get(id: string): Promise<CatalogItemDetail> {
    const { trx } = ctx();
    const item = await trx.selectFrom('catalog_item').selectAll().where('id', '=', id).executeTakeFirst();
    if (!item) throw new NotFoundError('Catalogue item', id);
    const [translations, prices, kpd, pending] = await Promise.all([
      trx.selectFrom('catalog_item_translation').select(['lang', 'name', 'description']).where('item_id', '=', id).orderBy('lang').execute(),
      trx.selectFrom('price_version').selectAll().where('item_id', '=', id).orderBy('valid_from', 'desc').execute(),
      trx.selectFrom('kpd_mapping').selectAll().where('item_id', '=', id).orderBy('valid_from', 'desc').execute(),
      trx
        .selectFrom('approval_request')
        .select(['id', 'kind', 'payload', 'requested_at'])
        .where('status', '=', 'pending')
        .where('kind', 'like', 'catalog.%')
        .where((eb) => eb.or([eb('entity_id', '=', id), eb('entity_id', 'like', `${id}:%`)]))
        .execute(),
    ]);
    return {
      ...toView(item, translations.map((t) => ({ lang: t.lang, name: t.name }))),
      translations,
      prices: prices.map((p) => ({ id: p.id, priceBook: p.price_book, currency: p.currency, unitPrice: p.unit_price, billingPeriod: p.billing_period, validFrom: p.valid_from, validTo: p.valid_to, tiers: p.tiers, tierMode: p.tier_mode, quantityRounding: p.quantity_rounding })),
      kpd: kpd.map((k) => ({ id: k.id, kpdCode: k.kpd_code, kpdVersion: k.kpd_version, validFrom: k.valid_from, validTo: k.valid_to, source: k.source })),
      pendingApprovals: pending.map((p) => ({ id: p.id, kind: p.kind, payload: p.payload, requestedAt: p.requested_at })),
    };
  }

  async create(input: CreateItemInput): Promise<CatalogItemDetail> {
    const problems = checkClassification(input);
    if (problems.length) throw new ValidationError('The item classification is inconsistent', problems);
    const c = ctx();
    const exists = await c.trx.selectFrom('catalog_item').select('id').where('code', '=', input.code).executeTakeFirst();
    if (exists) throw new ConflictError(`An item with code ${input.code} already exists`, 'duplicate_code');
    const item = await c.trx
      .insertInto('catalog_item')
      .values({
        tenant_id: c.tenantId,
        code: input.code,
        charge_type: input.chargeType,
        unit_code: input.unitCode,
        service_class: input.serviceClass,
        supply_type: input.supplyType,
        wht_type: input.whtType,
        grouping_category: input.groupingCategory,
        sales_channel: input.salesChannel,
        created_by: c.actor.type === 'user' ? c.actor.id : null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.saveTranslations(item.id, input.translations);
    await this.audit.record({ action: 'catalog.item.created', entityType: 'catalog_item', entityId: item.id, after: input });
    return this.get(item.id);
  }

  async update(id: string, input: UpdateItemInput): Promise<CatalogItemDetail> {
    const c = ctx();
    const before = await this.get(id);
    if (before.status === 'retired') throw new ConflictError('A retired item cannot be changed', 'item_retired');
    const changes: Record<string, unknown> = {};
    if (input.unitCode !== undefined) changes.unit_code = input.unitCode;
    if (input.groupingCategory !== undefined) changes.grouping_category = input.groupingCategory;
    if (input.salesChannel !== undefined) changes.sales_channel = input.salesChannel;
    if (input.classification) {
      if (before.status !== 'draft') {
        throw new ConflictError('The classification of an active item changes only through an approved change request', 'needs_approval');
      }
      const problems = checkClassification({ chargeType: before.chargeType as 'usage', ...input.classification });
      if (problems.length) throw new ValidationError('The item classification is inconsistent', problems);
      changes.service_class = input.classification.serviceClass;
      changes.supply_type = input.classification.supplyType;
      changes.wht_type = input.classification.whtType;
    }
    if (Object.keys(changes).length) await c.trx.updateTable('catalog_item').set(changes).where('id', '=', id).execute();
    if (input.translations) await this.saveTranslations(id, input.translations);
    const after = await this.get(id);
    await this.audit.record({
      action: 'catalog.item.updated',
      entityType: 'catalog_item',
      entityId: id,
      before: pickEditable(before),
      after: pickEditable(after),
    });
    return after;
  }

  /** Retiring stops new use from a date; history and issued invoices keep the item. */
  async retire(id: string, activeTo: string, reason: string): Promise<CatalogItemDetail> {
    const before = await this.get(id);
    if (before.status !== 'active') throw new ConflictError('Only an active item can be retired', 'not_active');
    if (before.activeFrom && activeTo < before.activeFrom) throw new ValidationError('The end date is before the start date');
    await ctx().trx.updateTable('catalog_item').set({ status: 'retired', active_to: activeTo }).where('id', '=', id).execute();
    await this.audit.record({ action: 'catalog.item.retired', entityType: 'catalog_item', entityId: id, before: { status: before.status }, after: { status: 'retired', activeTo }, metadata: { reason } });
    return this.get(id);
  }

  private async saveTranslations(itemId: string, translations: { lang: string; name: string; description?: string | undefined }[]): Promise<void> {
    const c = ctx();
    for (const t of translations) {
      await c.trx
        .insertInto('catalog_item_translation')
        .values({ item_id: itemId, tenant_id: c.tenantId, lang: t.lang, name: t.name, description: t.description ?? null })
        .onConflict((oc) => oc.columns(['item_id', 'lang']).doUpdateSet({ name: t.name, description: t.description ?? null }))
        .execute();
    }
  }
}

function toView(
  i: { id: string; code: string; charge_type: string; unit_code: string; service_class: string; supply_type: string; wht_type: string; grouping_category: string; sales_channel: string | null; status: string; active_from: string | null; active_to: string | null },
  names: { lang: string; name: string }[],
): CatalogItemView {
  return {
    id: i.id,
    code: i.code,
    chargeType: i.charge_type,
    unitCode: i.unit_code,
    serviceClass: i.service_class,
    supplyType: i.supply_type,
    whtType: i.wht_type,
    groupingCategory: i.grouping_category,
    salesChannel: i.sales_channel,
    status: i.status,
    activeFrom: i.active_from,
    activeTo: i.active_to,
    names: Object.fromEntries(names.map((n) => [n.lang, n.name])),
  };
}

function pickEditable(d: CatalogItemDetail) {
  return { unitCode: d.unitCode, groupingCategory: d.groupingCategory, salesChannel: d.salesChannel, serviceClass: d.serviceClass, supplyType: d.supplyType, whtType: d.whtType, translations: d.translations };
}
