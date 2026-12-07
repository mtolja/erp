import { Injectable } from '@nestjs/common';
import { aggregationFits, type Aggregation, type MeterMode } from '@erp/domain';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';

export interface MeterInput {
  code: string;
  name: string;
  unitCode: string;
  mode: MeterMode;
  aggregation: Aggregation;
  dimensions: string[];
  priceDimension: string | null;
  maxQuantity: string;
  lateAfterDays: number;
}

export interface MeterView extends MeterInput {
  id: string;
  status: string;
  items: { dimensionValue: string; itemId: string; itemCode: string }[];
}

/**
 * Meters: what source applications measure and which catalogue item each measurement bills
 * (spec §4.3 "every meter is configured in the catalog"). A meter itself carries no price; the
 * item's approved catalogue price or the contract's usage line does, so changing a meter never
 * changes an amount by itself.
 */
@Injectable()
export class MetersService {
  constructor(private readonly audit: AuditService) {}

  async list(): Promise<MeterView[]> {
    const { trx } = ctx();
    const meters = await trx.selectFrom('meter').selectAll().orderBy('code').execute();
    const items = await trx
      .selectFrom('meter_item as m')
      .innerJoin('catalog_item as i', 'i.id', 'm.item_id')
      .select(['m.meter_id', 'm.dimension_value', 'm.item_id', 'i.code'])
      .orderBy('m.dimension_value')
      .execute();
    return meters.map((m) => ({
      id: m.id,
      code: m.code,
      name: m.name,
      unitCode: m.unit_code,
      mode: m.mode,
      aggregation: m.aggregation,
      dimensions: m.dimensions,
      priceDimension: m.price_dimension,
      maxQuantity: m.max_quantity,
      lateAfterDays: m.late_after_days,
      status: m.status,
      items: items.filter((i) => i.meter_id === m.id).map((i) => ({ dimensionValue: i.dimension_value, itemId: i.item_id, itemCode: i.code })),
    }));
  }

  async get(id: string): Promise<MeterView> {
    const m = (await this.list()).find((x) => x.id === id);
    if (!m) throw new NotFoundError('Meter', id);
    return m;
  }

  async create(input: MeterInput): Promise<MeterView> {
    checkMeter(input);
    const c = ctx();
    const taken = await c.trx.selectFrom('meter').select('id').where('code', '=', input.code).executeTakeFirst();
    if (taken) throw new ConflictError(`Meter code ${input.code} is already used`, 'duplicate_meter_code');
    const row = await c.trx
      .insertInto('meter')
      .values({
        tenant_id: c.tenantId,
        code: input.code,
        name: input.name,
        unit_code: input.unitCode,
        mode: input.mode,
        aggregation: input.aggregation,
        dimensions: input.dimensions,
        price_dimension: input.priceDimension,
        max_quantity: input.maxQuantity,
        late_after_days: input.lateAfterDays,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'usage.meter_created', entityType: 'meter', entityId: row.id, after: input });
    return this.get(row.id);
  }

  /**
   * Sets which item a meter bills. With a price dimension, one item per dimension value (VaaS:
   * one item per AI service); without, exactly one item under the value ''.
   */
  async setItem(meterId: string, dimensionValue: string, itemId: string | null): Promise<MeterView> {
    const meter = await this.get(meterId);
    if (!meter.priceDimension && dimensionValue !== '') throw new ValidationError(`Meter ${meter.code} has no price dimension; map one item without a value`, undefined, 'no_price_dimension');
    if (meter.priceDimension && dimensionValue === '') throw new ValidationError(`Meter ${meter.code} is priced by ${meter.priceDimension}; give the ${meter.priceDimension} value`, undefined, 'dimension_value_required');
    const c = ctx();
    const before = meter.items.find((i) => i.dimensionValue === dimensionValue) ?? null;
    if (itemId === null) {
      await c.trx.deleteFrom('meter_item').where('meter_id', '=', meterId).where('dimension_value', '=', dimensionValue).execute();
    } else {
      const item = await c.trx.selectFrom('catalog_item').select(['code', 'charge_type', 'unit_code']).where('id', '=', itemId).executeTakeFirst();
      if (!item) throw new NotFoundError('Catalogue item', itemId);
      if (item.charge_type !== 'usage') throw new ValidationError(`${item.code} is a ${item.charge_type} item; a meter bills usage items only`, undefined, 'wrong_charge_type');
      if (item.unit_code !== meter.unitCode) throw new ValidationError(`${item.code} is sold in ${item.unit_code} but the meter measures ${meter.unitCode}`, undefined, 'unit_mismatch');
      await c.trx
        .insertInto('meter_item')
        .values({ tenant_id: c.tenantId, meter_id: meterId, dimension_value: dimensionValue, item_id: itemId })
        .onConflict((oc) => oc.columns(['meter_id', 'dimension_value']).doUpdateSet({ item_id: itemId }))
        .execute();
    }
    await this.audit.record({ action: 'usage.meter_item_set', entityType: 'meter', entityId: meterId, before, after: { dimensionValue, itemId } });
    return this.get(meterId);
  }

  async retire(meterId: string): Promise<MeterView> {
    await this.get(meterId);
    await ctx().trx.updateTable('meter').set({ status: 'retired' }).where('id', '=', meterId).execute();
    await this.audit.record({ action: 'usage.meter_retired', entityType: 'meter', entityId: meterId });
    return this.get(meterId);
  }
}

function checkMeter(m: MeterInput): void {
  if (!aggregationFits(m.mode, m.aggregation)) {
    throw new ValidationError(m.mode === 'event' ? 'Event meters add up their records (aggregation "sum")' : 'Snapshot meters use max, last or daily_average', undefined, 'aggregation_mismatch');
  }
  if (m.priceDimension && !m.dimensions.includes(m.priceDimension)) {
    throw new ValidationError(`The price dimension ${m.priceDimension} must be one of the meter's dimensions`, undefined, 'unknown_price_dimension');
  }
  if (new Set(m.dimensions).size !== m.dimensions.length) throw new ValidationError('Dimensions are listed twice', undefined, 'duplicate_dimension');
}
