import { Injectable, type OnModuleInit } from '@nestjs/common';
import { checkClassification, checkRatingRule, dayBefore, RatingRuleError, type ChargeType, type SupplyType, type Tier, type WhtType } from '@erp/domain';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import type { KpdInput, PriceInput } from './catalog.schemas.js';

/** Approval kinds for catalogue changes that affect every future invoice (gap review M13). */
export const CATALOG_ACTIVATE = 'catalog.item.activate';
export const CATALOG_CLASSIFICATION = 'catalog.item.classification';
export const CATALOG_PRICE = 'catalog.price.add';
export const CATALOG_KPD = 'catalog.kpd.add';

/** Who may approve. Tax-relevant fields need tax or finance; prices need finance. */
const TAX_APPROVERS = ['tax_manager', 'finance_approver', 'org_owner'];
const PRICE_APPROVERS = ['finance_approver', 'org_owner'];

/** Languages every active item needs a name in (spec §4.6: HR and EN at launch). */
const REQUIRED_LANGUAGES = ['hr', 'en'];

type ActivatePayload = { itemId: string; activeFrom: string };
type ClassificationPayload = { itemId: string; serviceClass: string; supplyType: SupplyType; whtType: WhtType };
type PricePayload = {
  itemId: string;
  currency: string;
  unitPrice: string;
  billingPeriod: 'month' | 'quarter' | 'year' | null;
  priceBook: string;
  validFrom: string;
  /** Usage items only; absent in requests made before tiers existed. */
  tiers?: Tier[] | null;
  tierMode?: 'graduated' | 'volume';
  quantityRounding?: 'none' | 'up';
};
type KpdPayload = { itemId: string; kpdCode: string; kpdVersion: string; validFrom: string; source: string };

/**
 * Catalogue changes that need a second person. Each `request...` method stores a proposal;
 * the matching handler below applies it when someone else approves.
 */
@Injectable()
export class CatalogChangeRequests implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<ActivatePayload>(CATALOG_ACTIVATE, {
      approverRoles: TAX_APPROVERS,
      validate: (p) => this.checkActivation(p.itemId),
      apply: async (p, req) => {
        await this.checkActivation(p.itemId);
        await ctx().trx.updateTable('catalog_item').set({ status: 'active', active_from: p.activeFrom }).where('id', '=', p.itemId).execute();
        await this.audit.record({ action: 'catalog.item.activated', entityType: 'catalog_item', entityId: p.itemId, after: p, metadata: { approvalId: req.id } });
      },
    });

    this.approvals.register<ClassificationPayload>(CATALOG_CLASSIFICATION, {
      approverRoles: TAX_APPROVERS,
      validate: async (p) => {
        const item = await this.item(p.itemId);
        const problems = checkClassification({ chargeType: item.charge_type as ChargeType, ...p });
        if (problems.length) throw new ValidationError('The item classification is inconsistent', problems);
      },
      apply: async (p, req) => {
        await ctx().trx.updateTable('catalog_item').set({ service_class: p.serviceClass, supply_type: p.supplyType, wht_type: p.whtType }).where('id', '=', p.itemId).execute();
        await this.audit.record({ action: 'catalog.item.reclassified', entityType: 'catalog_item', entityId: p.itemId, before: req.currentValue, after: p, metadata: { approvalId: req.id } });
      },
    });

    this.approvals.register<PricePayload>(CATALOG_PRICE, {
      approverRoles: PRICE_APPROVERS,
      validate: (p) => this.checkNoLaterVersion('price_version', p.itemId, p.validFrom, { priceBook: p.priceBook, currency: p.currency }),
      apply: async (p, req) => {
        await this.checkNoLaterVersion('price_version', p.itemId, p.validFrom, { priceBook: p.priceBook, currency: p.currency });
        const c = ctx();
        // A price change applies to new periods (spec §4.2): end the current version the day before.
        await c.trx
          .updateTable('price_version')
          .set({ valid_to: dayBefore(p.validFrom) })
          .where('item_id', '=', p.itemId)
          .where('price_book', '=', p.priceBook)
          .where('currency', '=', p.currency)
          .where('valid_from', '<', p.validFrom)
          .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>=', p.validFrom)]))
          .execute();
        await c.trx
          .insertInto('price_version')
          .values({
            tenant_id: c.tenantId,
            item_id: p.itemId,
            price_book: p.priceBook,
            currency: p.currency,
            unit_price: p.unitPrice,
            billing_period: p.billingPeriod,
            valid_from: p.validFrom,
            approval_id: req.id,
            tiers: p.tiers ? JSON.stringify(p.tiers) : null,
            tier_mode: p.tierMode ?? 'graduated',
            quantity_rounding: p.quantityRounding ?? 'none',
          })
          .execute();
        await this.audit.record({ action: 'catalog.price.added', entityType: 'catalog_item', entityId: p.itemId, before: req.currentValue, after: p, metadata: { approvalId: req.id } });
      },
    });

    this.approvals.register<KpdPayload>(CATALOG_KPD, {
      approverRoles: TAX_APPROVERS,
      validate: (p) => this.checkNoLaterVersion('kpd_mapping', p.itemId, p.validFrom),
      apply: async (p, req) => {
        await this.checkNoLaterVersion('kpd_mapping', p.itemId, p.validFrom);
        const c = ctx();
        await c.trx
          .updateTable('kpd_mapping')
          .set({ valid_to: dayBefore(p.validFrom) })
          .where('item_id', '=', p.itemId)
          .where('valid_from', '<', p.validFrom)
          .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>=', p.validFrom)]))
          .execute();
        await c.trx
          .insertInto('kpd_mapping')
          .values({ tenant_id: c.tenantId, item_id: p.itemId, kpd_code: p.kpdCode, kpd_version: p.kpdVersion, valid_from: p.validFrom, source: p.source, approval_id: req.id })
          .execute();
        await this.audit.record({ action: 'catalog.kpd.added', entityType: 'catalog_item', entityId: p.itemId, before: req.currentValue, after: p, metadata: { approvalId: req.id } });
      },
    });
  }

  // ------------------------------------------------------------------ requests (maker side)

  async requestActivation(itemId: string, activeFrom: string, reason: string): Promise<ApprovalRequestView> {
    const item = await this.item(itemId);
    if (item.status !== 'draft') throw new ConflictError(`The item is already ${item.status}`, 'not_draft');
    return this.approvals.request({ kind: CATALOG_ACTIVATE, entityType: 'catalog_item', entityId: itemId, payload: { itemId, activeFrom }, currentValue: { status: item.status }, reason });
  }

  async requestClassification(itemId: string, change: Omit<ClassificationPayload, 'itemId'>, reason: string): Promise<ApprovalRequestView> {
    const item = await this.item(itemId);
    if (item.status === 'draft') throw new ConflictError('Edit a draft item directly; approval is needed only once it is active', 'is_draft');
    return this.approvals.request({
      kind: CATALOG_CLASSIFICATION,
      entityType: 'catalog_item',
      entityId: itemId,
      payload: { itemId, ...change },
      currentValue: { serviceClass: item.service_class, supplyType: item.supply_type, whtType: item.wht_type },
      reason,
    });
  }

  async requestPrice(itemId: string, input: PriceInput): Promise<ApprovalRequestView> {
    const item = await this.item(itemId);
    if (item.status === 'retired') throw new ConflictError('A retired item cannot get a new price', 'item_retired');
    if (item.charge_type === 'recurring' && !input.billingPeriod) throw new ValidationError('A recurring item needs a billing period (month, quarter or year)');
    if (item.charge_type !== 'recurring' && input.billingPeriod) throw new ValidationError('Only recurring items have a billing period');
    if (item.charge_type !== 'usage' && (input.tiers || input.quantityRounding !== 'none')) throw new ValidationError('Tiers and quantity rounding are for usage items only', undefined, 'tiers_not_usage');
    try {
      checkRatingRule({ tiers: input.tiers, unitPrice: input.unitPrice, includedQuantity: '0', minimumCharge: null });
    } catch (e) {
      if (e instanceof RatingRuleError) throw new ValidationError(e.message, undefined, e.code);
      throw e;
    }
    const current = await ctx()
      .trx.selectFrom('price_version')
      .select(['unit_price', 'valid_from', 'valid_to', 'billing_period'])
      .where('item_id', '=', itemId)
      .where('price_book', '=', input.priceBook)
      .where('currency', '=', input.currency)
      .orderBy('valid_from', 'desc')
      .executeTakeFirst();
    const payload: PricePayload = { itemId, currency: input.currency, unitPrice: input.unitPrice, billingPeriod: input.billingPeriod, priceBook: input.priceBook, validFrom: input.validFrom, tiers: input.tiers, tierMode: input.tierMode, quantityRounding: input.quantityRounding };
    return this.approvals.request({
      kind: CATALOG_PRICE,
      entityType: 'catalog_item',
      entityId: `${itemId}:${input.priceBook}:${input.currency}`,
      payload,
      currentValue: current ? { unitPrice: current.unit_price, validFrom: current.valid_from, validTo: current.valid_to, billingPeriod: current.billing_period } : null,
      reason: input.reason,
    });
  }

  async requestKpd(itemId: string, input: KpdInput): Promise<ApprovalRequestView> {
    const item = await this.item(itemId);
    if (item.status === 'retired') throw new ConflictError('A retired item cannot get a new KPD code', 'item_retired');
    const current = await ctx().trx.selectFrom('kpd_mapping').select(['kpd_code', 'valid_from']).where('item_id', '=', itemId).orderBy('valid_from', 'desc').executeTakeFirst();
    return this.approvals.request({
      kind: CATALOG_KPD,
      entityType: 'catalog_item',
      entityId: `${itemId}:kpd`,
      payload: { itemId, kpdCode: input.kpdCode, kpdVersion: input.kpdVersion, validFrom: input.validFrom, source: input.source },
      currentValue: current ? { kpdCode: current.kpd_code, validFrom: current.valid_from } : null,
      reason: input.reason,
    });
  }

  // ------------------------------------------------------------------ checks

  private async item(itemId: string) {
    const item = await ctx().trx.selectFrom('catalog_item').selectAll().where('id', '=', itemId).executeTakeFirst();
    if (!item) throw new NotFoundError('Catalogue item', itemId);
    return item;
  }

  private async checkActivation(itemId: string): Promise<void> {
    const item = await this.item(itemId);
    if (item.status !== 'draft') throw new ConflictError(`The item is already ${item.status}`, 'not_draft');
    const langs = (await ctx().trx.selectFrom('catalog_item_translation').select('lang').where('item_id', '=', itemId).execute()).map((t) => t.lang);
    const missing = REQUIRED_LANGUAGES.filter((l) => !langs.includes(l));
    if (missing.length) throw new ValidationError(`The item needs a name in: ${missing.join(', ')}`, { missingLanguages: missing }, 'missing_translation');
  }

  /**
   * New versions may only start after every existing one has started; inserting in the middle of
   * history would silently re-price or re-classify periods that may already be invoiced.
   */
  private async checkNoLaterVersion(table: 'price_version' | 'kpd_mapping', itemId: string, validFrom: string, scope?: { priceBook: string; currency: string }): Promise<void> {
    let q = ctx().trx.selectFrom(table).select('valid_from').where('item_id', '=', itemId).where('valid_from', '>=', validFrom);
    if (scope && table === 'price_version') q = q.where('price_book', '=', scope.priceBook).where('currency', '=', scope.currency);
    const later = await q.executeTakeFirst();
    if (later) throw new ConflictError(`A version starting ${later.valid_from} already exists; a new version must start after it`, 'version_order');
  }
}
