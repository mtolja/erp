import { Injectable, Logger } from '@nestjs/common';
import { addDays, dec, zagrebDateOf } from '@erp/domain';
import { createHash } from 'node:crypto';
import { ctx } from '../infra/db/context.js';
import type { UsageCaller } from './api-clients.service.js';

/** One record as the source sends it (spec §4.3 common record). Validated for shape by the controller. */
export interface UsageRecordInput {
  eventId: string;
  accountId: string;
  meterCode: string;
  /** Event time (events) or the moment the snapshot quantity took effect (snapshots), with a time zone. */
  occurredAt: string;
  quantity: string;
  unit: string;
  source?: string | undefined;
  dimensions?: Record<string, string> | undefined;
  externalReference?: string | undefined;
  /** Corrections: the event_id this record reverses, with a negative quantity. */
  reversesEventId?: string | undefined;
}

export type RecordStatus = 'accepted' | 'quarantined' | 'rejected' | 'duplicate';

export interface RecordError {
  code: string;
  message: string;
  field?: string;
}

export interface RecordResult {
  eventId: string;
  status: RecordStatus;
  /** For a duplicate: the outcome the original got. */
  originalStatus?: Exclude<RecordStatus, 'duplicate'>;
  recordId?: string;
  errors: RecordError[];
}

export interface IngestResult {
  correlationId: string;
  dryRun: boolean;
  summary: Record<RecordStatus, number>;
  results: RecordResult[];
}

type Kind = 'event' | 'snapshot';

/** Everything a record resolved to, or why it could not be. */
interface Checked {
  errors: RecordError[];
  quarantine: RecordError | null;
  billingAccountId: string | null;
  meterId: string | null;
  itemId: string | null;
  usageDay: string | null;
  reversesRecordId: string | null;
}

/**
 * Takes usage records from source applications (spec §4.3). Every record gets its own answer:
 * accepted, quarantined (kept, but a person decides before it is billed), rejected (with stable
 * error codes the source can act on) or duplicate (the original answer, never billed twice).
 *
 * Records are processed one by one inside the request transaction; the unique key on
 * (source, event_id) makes concurrent replays safe.
 */
@Injectable()
export class UsageIngestService {
  private readonly log = new Logger(UsageIngestService.name);

  async ingest(kind: Kind, records: UsageRecordInput[], caller: UsageCaller, dryRun: boolean): Promise<IngestResult> {
    const results: RecordResult[] = [];
    for (const r of records) results.push(await this.one(kind, r, caller, dryRun));
    const summary = { accepted: 0, quarantined: 0, rejected: 0, duplicate: 0 };
    for (const r of results) summary[r.status] += 1;
    const correlationId = ctx().correlationId;
    this.log.log({ msg: 'usage batch received', kind, source: caller.source, clientId: caller.clientId, dryRun, ...summary, correlationId });
    return { correlationId, dryRun, summary, results };
  }

  /** The stored outcome of one record, for the status lookup endpoint. */
  async status(source: string, eventId: string): Promise<RecordResult | null> {
    const row = await ctx().trx.selectFrom('usage_record').select(['id', 'event_id', 'state', 'error_code', 'error_message']).where('source', '=', source).where('event_id', '=', eventId).executeTakeFirst();
    if (!row) return null;
    return { eventId: row.event_id, status: row.state, recordId: row.id, errors: row.error_code ? [{ code: row.error_code, message: row.error_message ?? '' }] : [] };
  }

  /**
   * Operational replay (spec §4.3): checks a rejected record again after its cause was fixed
   * (e.g. the missing meter mapping was added). What was received is unchanged; only the outcome is.
   */
  async revalidate(recordId: string): Promise<RecordResult> {
    const { trx } = ctx();
    const row = await trx.selectFrom('usage_record').selectAll().where('id', '=', recordId).executeTakeFirstOrThrow();
    const client = row.api_client_id ? await trx.selectFrom('api_client').select(['allowed_meters']).where('id', '=', row.api_client_id).executeTakeFirst() : undefined;
    const caller: UsageCaller = { tenantId: row.tenant_id, clientId: row.api_client_id ?? '', source: row.source, allowedMeters: client?.allowed_meters ?? [] };
    const input: UsageRecordInput = {
      eventId: row.event_id,
      accountId: row.account_code ?? '',
      meterCode: row.meter_code ?? '',
      occurredAt: row.occurred_at?.toISOString() ?? '',
      quantity: row.quantity ? dec(row.quantity).toFixed() : '',
      unit: row.unit ?? '',
      dimensions: row.dimensions as Record<string, string>,
      reversesEventId: row.reverses_event_id ?? undefined,
    };
    const checked = await this.check(row.kind, input, caller);
    const state = checked.errors.length ? 'rejected' : checked.quarantine ? 'quarantined' : 'accepted';
    const errors = checked.errors.length ? checked.errors : checked.quarantine ? [checked.quarantine] : [];
    await trx
      .updateTable('usage_record')
      .set({
        state,
        error_code: errors[0]?.code ?? null,
        error_message: errors.length ? errors.map((e) => e.message).join('; ') : null,
        billing_account_id: state === 'rejected' ? null : checked.billingAccountId,
        meter_id: state === 'rejected' ? null : checked.meterId,
        item_id: state === 'rejected' ? null : checked.itemId,
        usage_day: state === 'rejected' ? null : checked.usageDay,
        reverses_record_id: checked.reversesRecordId,
      })
      .where('id', '=', recordId)
      .execute();
    return { eventId: row.event_id, status: state, recordId, errors };
  }

  private async one(kind: Kind, r: UsageRecordInput, caller: UsageCaller, dryRun: boolean): Promise<RecordResult> {
    const c = ctx();
    const hash = payloadHash(kind, r);
    const existing = await c.trx.selectFrom('usage_record').select(['id', 'state', 'payload_sha256', 'error_code', 'error_message']).where('source', '=', caller.source).where('event_id', '=', r.eventId).executeTakeFirst();
    if (existing) {
      if (!existing.payload_sha256.equals(hash)) {
        return { eventId: r.eventId, status: 'rejected', errors: [{ code: 'event_id_reused', message: `event_id ${r.eventId} was already received with different content; send a reversal and a new event instead`, field: 'eventId' }] };
      }
      return { eventId: r.eventId, status: 'duplicate', originalStatus: existing.state, recordId: existing.id, errors: existing.error_code ? [{ code: existing.error_code, message: existing.error_message ?? '' }] : [] };
    }

    const checked = await this.check(kind, r, caller);
    const state = checked.errors.length ? 'rejected' : checked.quarantine ? 'quarantined' : 'accepted';
    const errors = checked.errors.length ? checked.errors : checked.quarantine ? [checked.quarantine] : [];
    if (dryRun) return { eventId: r.eventId, status: state, errors };

    const first = errors[0];
    const row = await c.trx
      .insertInto('usage_record')
      .values({
        tenant_id: c.tenantId,
        api_client_id: caller.clientId,
        source: caller.source,
        event_id: r.eventId,
        payload_sha256: hash,
        kind,
        state,
        // The first error is stored; the response lists all of them.
        error_code: first?.code ?? null,
        error_message: first ? errors.map((e) => e.message).join('; ') : null,
        account_code: r.accountId,
        meter_code: r.meterCode,
        unit: r.unit,
        reverses_event_id: r.reversesEventId ?? null,
        billing_account_id: state === 'rejected' ? null : checked.billingAccountId,
        meter_id: state === 'rejected' ? null : checked.meterId,
        item_id: state === 'rejected' ? null : checked.itemId,
        occurred_at: validTimestamp(r.occurredAt) ? new Date(r.occurredAt) : null,
        usage_day: state === 'rejected' ? null : checked.usageDay,
        quantity: isDecimal(r.quantity) ? r.quantity : null,
        dimensions: JSON.stringify(r.dimensions ?? {}),
        external_reference: r.externalReference ?? null,
        reverses_record_id: checked.reversesRecordId,
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'source', 'event_id']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!row) {
      // Another request stored the same event_id a moment ago: answer as a replay.
      return this.one(kind, r, caller, dryRun);
    }
    return { eventId: r.eventId, status: state, recordId: row.id, errors };
  }

  private async check(kind: Kind, r: UsageRecordInput, caller: UsageCaller): Promise<Checked> {
    const { trx } = ctx();
    const out: Checked = { errors: [], quarantine: null, billingAccountId: null, meterId: null, itemId: null, usageDay: null, reversesRecordId: null };
    const fail = (code: string, message: string, field?: string) => out.errors.push(field ? { code, message, field } : { code, message });

    if (r.source !== undefined && r.source !== caller.source) fail('source_mismatch', `This API key sends for source ${caller.source}, not ${r.source}`, 'source');

    // Time
    if (!validTimestamp(r.occurredAt)) {
      fail('invalid_timestamp', 'occurredAt must be an ISO 8601 timestamp with a time zone, e.g. 2026-11-05T14:03:00Z', 'occurredAt');
    } else {
      out.usageDay = zagrebDateOf(r.occurredAt);
      // Five minutes of clock skew are tolerated.
      if (new Date(r.occurredAt).getTime() > Date.now() + 5 * 60_000) fail('occurred_in_future', 'occurredAt is in the future', 'occurredAt');
    }

    // Meter
    const meter = await trx.selectFrom('meter').selectAll().where('code', '=', r.meterCode).executeTakeFirst();
    if (!meter) fail('meter_unknown', `No meter with code ${r.meterCode}`, 'meterCode');
    else {
      out.meterId = meter.id;
      if (meter.status !== 'active') fail('meter_retired', `Meter ${meter.code} is retired`, 'meterCode');
      if (caller.allowedMeters.length && !caller.allowedMeters.includes(meter.code)) fail('meter_not_allowed', `This API key may not send meter ${meter.code}`, 'meterCode');
      if (meter.mode !== kind) fail('wrong_endpoint', `Meter ${meter.code} takes ${meter.mode}s; send it to the ${meter.mode === 'event' ? 'events' : 'snapshots'} endpoint`, 'meterCode');
      if (r.unit !== meter.unit_code) fail('unit_mismatch', `Meter ${meter.code} is measured in ${meter.unit_code}, not ${r.unit}`, 'unit');

      // Dimensions
      const dims = r.dimensions ?? {};
      for (const key of Object.keys(dims)) if (!meter.dimensions.includes(key)) fail('dimension_not_allowed', `Meter ${meter.code} has no dimension ${key} (allowed: ${meter.dimensions.join(', ') || 'none'})`, `dimensions.${key}`);
      const priceValue = meter.price_dimension ? dims[meter.price_dimension] : '';
      if (meter.price_dimension && !priceValue) fail('dimension_missing', `Meter ${meter.code} needs dimension ${meter.price_dimension}`, `dimensions.${meter.price_dimension}`);
      else {
        const map = await trx.selectFrom('meter_item').select('item_id').where('meter_id', '=', meter.id).where('dimension_value', '=', priceValue ?? '').executeTakeFirst();
        if (map) out.itemId = map.item_id;
        else fail('item_unmapped', meter.price_dimension ? `${meter.price_dimension} "${priceValue}" is not priced yet on meter ${meter.code}` : `Meter ${meter.code} is not linked to a catalogue item yet`, meter.price_dimension ? `dimensions.${meter.price_dimension}` : 'meterCode');
      }

      // Quantity
      if (!isDecimal(r.quantity)) fail('invalid_quantity', 'quantity must be a decimal string, e.g. "12" or "0.5"', 'quantity');
      else {
        const q = dec(r.quantity);
        if (q.abs().greaterThan(meter.max_quantity)) fail('quantity_out_of_bounds', `quantity exceeds the meter's limit of ${dec(meter.max_quantity).toFixed()} per record`, 'quantity');
        if (q.isNegative() && !r.reversesEventId) fail('negative_quantity', 'A negative quantity is only allowed in a reversal (reversesEventId)', 'quantity');
        if (kind === 'snapshot' && q.isNegative()) fail('negative_quantity', 'A snapshot quantity cannot be negative; send a new snapshot to correct one', 'quantity');
      }
    }

    // Account: the account_id is the billing account code agreed with the source application.
    const account = await trx.selectFrom('billing_account').select(['id', 'status']).where('code', '=', r.accountId).executeTakeFirst();
    if (!account) fail('account_unknown', `No billing account with code ${r.accountId}`, 'accountId');
    else if (account.status !== 'active') fail('account_closed', `Billing account ${r.accountId} is closed`, 'accountId');
    else out.billingAccountId = account.id;

    // Reversal
    if (r.reversesEventId) {
      if (kind === 'snapshot') fail('reversal_not_for_snapshots', 'Snapshots are corrected by a newer snapshot, not a reversal', 'reversesEventId');
      const original = await trx.selectFrom('usage_record').select(['id', 'state', 'quantity', 'item_id', 'billing_account_id', 'usage_day']).where('source', '=', caller.source).where('event_id', '=', r.reversesEventId).executeTakeFirst();
      if (!original || original.state === 'rejected') fail('reversal_unknown', `No accepted record with event_id ${r.reversesEventId} to reverse`, 'reversesEventId');
      else {
        out.reversesRecordId = original.id;
        if (original.item_id !== out.itemId || original.billing_account_id !== out.billingAccountId) fail('reversal_mismatch', 'A reversal must have the same account, meter and priced dimension as the record it reverses', 'reversesEventId');
        if (isDecimal(r.quantity)) {
          const already = await trx.selectFrom('usage_record').select((e) => e.fn.coalesce(e.fn.sum<string>('quantity'), e.val('0')).as('q')).where('reverses_record_id', '=', original.id).where('state', '!=', 'rejected').executeTakeFirstOrThrow();
          const left = dec(original.quantity!).plus(already.q);
          if (!dec(r.quantity).isNegative() || dec(r.quantity).abs().greaterThan(left)) fail('reversal_exceeds', `A reversal must be negative and at most ${left.toFixed()} (what is left of the original)`, 'quantity');
        }
        // A reversal belongs to the day of the usage it corrects.
        out.usageDay = original.usage_day;
      }
    }

    if (out.errors.length === 0) out.quarantine = await this.lateCheck(meter!.late_after_days, out.billingAccountId!, out.itemId!, out.usageDay!);
    return out;
  }

  /**
   * Quarantine (spec §4.3 late-arrival window): usage for a month that is already invoiced, or
   * older than the meter's window, waits for a person to release it into the next invoice.
   */
  private async lateCheck(lateAfterDays: number, billingAccountId: string, itemId: string, usageDay: string): Promise<RecordError | null> {
    const billed = await ctx()
      .trx.selectFrom('contract_usage_line as u')
      .innerJoin('contract as c', 'c.id', 'u.contract_id')
      .select('u.billed_through')
      .where('c.billing_account_id', '=', billingAccountId)
      .where('u.item_id', '=', itemId)
      .where('u.billed_through', '>=', usageDay)
      .executeTakeFirst();
    if (billed) return { code: 'period_invoiced', message: `Usage for ${usageDay} is already invoiced (through ${billed.billed_through}); a person must release it into the next invoice` };
    const today = zagrebDateOf(new Date());
    if (usageDay < addDays(today, -lateAfterDays)) return { code: 'late_arrival', message: `Usage from ${usageDay} arrived more than ${lateAfterDays} days late; a person must release it` };
    return null;
  }
}

function payloadHash(kind: Kind, r: UsageRecordInput): Buffer {
  const canonical = JSON.stringify([kind, r.accountId, r.meterCode, r.occurredAt, r.quantity, r.unit, r.externalReference ?? null, r.reversesEventId ?? null, Object.entries(r.dimensions ?? {}).sort(([a], [b]) => a.localeCompare(b))]);
  return createHash('sha256').update(canonical).digest();
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
function validTimestamp(v: string): boolean {
  return TIMESTAMP.test(v) && !Number.isNaN(new Date(v).getTime());
}

function isDecimal(v: string): boolean {
  return /^-?\d{1,13}(\.\d{1,6})?$/.test(v);
}
