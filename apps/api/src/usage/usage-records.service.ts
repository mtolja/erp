import { Injectable } from '@nestjs/common';
import { dec } from '@erp/domain';
import { sql } from 'kysely';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError } from '../common/errors.js';
import { ctx, userId } from '../infra/db/context.js';
import { UsageIngestService, type RecordResult } from './usage-ingest.service.js';

export interface UsageRecordView {
  id: string;
  source: string;
  eventId: string;
  kind: string;
  state: string;
  errorCode: string | null;
  errorMessage: string | null;
  accountCode: string | null;
  customerName: string | null;
  meterCode: string | null;
  itemCode: string | null;
  occurredAt: Date | null;
  usageDay: string | null;
  quantity: string | null;
  unit: string | null;
  dimensions: Record<string, unknown>;
  reversesEventId: string | null;
  receivedAt: Date;
  reviewReason: string | null;
  invoiceNumber: string | null;
  invoiceId: string | null;
  billedAt: Date | null;
}

export interface RecordFilter {
  state?: 'accepted' | 'quarantined' | 'rejected' | undefined;
  source?: string | undefined;
  meterCode?: string | undefined;
  accountCode?: string | undefined;
  eventId?: string | undefined;
  billed?: boolean | undefined;
  limit: number;
}

/** One row of the reconciliation report: per source, meter and Zagreb month. */
export interface ReconciliationRow {
  source: string;
  meterCode: string;
  month: string;
  accepted: number;
  quarantined: number;
  rejected: number;
  acceptedQuantity: string;
  billedQuantity: string;
  unbilledQuantity: string;
  lastReceivedAt: Date;
}

/**
 * Browsing usage records, the quarantine decisions and the reconciliation report (spec §4.3:
 * per-record status, operational replay, reconciliation by source, meter and period).
 */
@Injectable()
export class UsageRecordsService {
  constructor(
    private readonly audit: AuditService,
    private readonly ingest: UsageIngestService,
  ) {}

  async list(f: RecordFilter): Promise<UsageRecordView[]> {
    let q = ctx()
      .trx.selectFrom('usage_record as r')
      .leftJoin('billing_account as b', 'b.id', 'r.billing_account_id')
      .leftJoin('customer as c', 'c.id', 'b.customer_id')
      .leftJoin('catalog_item as i', 'i.id', 'r.item_id')
      .leftJoin('invoice_line as l', 'l.id', 'r.invoice_line_id')
      .leftJoin('invoice as inv', 'inv.id', 'l.invoice_id')
      .selectAll('r')
      .select(['c.legal_name', 'i.code as item_code', 'inv.number as invoice_number', 'inv.id as invoice_id'])
      .orderBy('r.received_at', 'desc')
      .limit(f.limit);
    if (f.state) q = q.where('r.state', '=', f.state);
    if (f.source) q = q.where('r.source', '=', f.source);
    if (f.meterCode) q = q.where('r.meter_code', '=', f.meterCode);
    if (f.accountCode) q = q.where('r.account_code', '=', f.accountCode);
    if (f.eventId) q = q.where('r.event_id', '=', f.eventId);
    if (f.billed !== undefined) q = q.where('r.billed_at', f.billed ? 'is not' : 'is', null);
    return (await q.execute()).map((r) => ({
      id: r.id,
      source: r.source,
      eventId: r.event_id,
      kind: r.kind,
      state: r.state,
      errorCode: r.error_code,
      errorMessage: r.error_message,
      accountCode: r.account_code,
      customerName: r.legal_name,
      meterCode: r.meter_code,
      itemCode: r.item_code,
      occurredAt: r.occurred_at,
      usageDay: r.usage_day,
      quantity: r.quantity,
      unit: r.unit,
      dimensions: r.dimensions,
      reversesEventId: r.reverses_event_id,
      receivedAt: r.received_at,
      reviewReason: r.review_reason,
      invoiceNumber: r.billed_at ? r.invoice_number : null,
      invoiceId: r.billed_at ? r.invoice_id : null,
      billedAt: r.billed_at,
    }));
  }

  /** A person lets a quarantined record into the next invoice run. */
  async release(id: string, reason: string): Promise<void> {
    await this.quarantined(id);
    await ctx().trx.updateTable('usage_record').set({ state: 'accepted', reviewed_by: userId(), reviewed_at: new Date(), review_reason: reason }).where('id', '=', id).execute();
    await this.audit.record({ action: 'usage.record_released', entityType: 'usage_record', entityId: id, metadata: { reason } });
  }

  /** A person decides a quarantined record is never billed. It stays as evidence. */
  async reject(id: string, reason: string): Promise<void> {
    await this.quarantined(id);
    await ctx()
      .trx.updateTable('usage_record')
      .set({ state: 'rejected', error_code: 'rejected_by_reviewer', error_message: reason, reviewed_by: userId(), reviewed_at: new Date(), review_reason: reason })
      .where('id', '=', id)
      .execute();
    await this.audit.record({ action: 'usage.record_rejected', entityType: 'usage_record', entityId: id, metadata: { reason } });
  }

  /** Checks a rejected record again, e.g. after the missing meter mapping was added. */
  async replay(id: string): Promise<RecordResult> {
    const row = await ctx().trx.selectFrom('usage_record').select(['state', 'error_code']).where('id', '=', id).executeTakeFirst();
    if (!row) throw new NotFoundError('Usage record', id);
    if (row.state !== 'rejected') throw new ConflictError('Only rejected records can be replayed', 'not_rejected');
    if (row.error_code === 'rejected_by_reviewer') throw new ConflictError('A person rejected this record; it is not replayed', 'rejected_by_reviewer');
    const result = await this.ingest.revalidate(id);
    await this.audit.record({ action: 'usage.record_replayed', entityType: 'usage_record', entityId: id, after: { status: result.status, errors: result.errors } });
    return result;
  }

  async reconciliation(months: number): Promise<ReconciliationRow[]> {
    const rows = await sql<{
      source: string;
      meter_code: string;
      month: string;
      accepted: string;
      quarantined: string;
      rejected: string;
      accepted_quantity: string;
      billed_quantity: string;
      last_received_at: Date;
    }>`
      SELECT r.source,
             coalesce(r.meter_code, '?') AS meter_code,
             to_char(coalesce(r.usage_day, (r.received_at AT TIME ZONE 'Europe/Zagreb')::date), 'YYYY-MM') AS month,
             count(*) FILTER (WHERE r.state = 'accepted') AS accepted,
             count(*) FILTER (WHERE r.state = 'quarantined') AS quarantined,
             count(*) FILTER (WHERE r.state = 'rejected') AS rejected,
             coalesce(sum(r.quantity) FILTER (WHERE r.state = 'accepted'), 0)::text AS accepted_quantity,
             coalesce(sum(r.quantity) FILTER (WHERE r.billed_at IS NOT NULL), 0)::text AS billed_quantity,
             max(r.received_at) AS last_received_at
      FROM usage_record r
      WHERE r.received_at >= now() - make_interval(months => ${months})
      GROUP BY 1, 2, 3
      ORDER BY 3 DESC, 1, 2`.execute(ctx().trx);
    return rows.rows.map((r) => ({
      source: r.source,
      meterCode: r.meter_code,
      month: r.month,
      accepted: Number(r.accepted),
      quarantined: Number(r.quarantined),
      rejected: Number(r.rejected),
      acceptedQuantity: r.accepted_quantity,
      billedQuantity: r.billed_quantity,
      unbilledQuantity: dec(r.accepted_quantity).minus(r.billed_quantity).toFixed(),
      lastReceivedAt: r.last_received_at,
    }));
  }

  private async quarantined(id: string): Promise<void> {
    const row = await ctx().trx.selectFrom('usage_record').select('state').where('id', '=', id).executeTakeFirst();
    if (!row) throw new NotFoundError('Usage record', id);
    if (row.state !== 'quarantined') throw new ConflictError(`The record is ${row.state}, not quarantined`, 'not_quarantined');
  }
}
