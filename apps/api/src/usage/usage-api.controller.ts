import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Public } from '../auth/decorators.js';
import { NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import { Database } from '../infra/db/database.js';
import { ApiClientsService, type UsageCaller } from './api-clients.service.js';
import { UsageIngestService, type IngestResult, type RecordResult, type UsageRecordInput } from './usage-ingest.service.js';
import { UsageRateLimit } from './usage-rate-limit.js';

/** Most records one call may carry; larger loads are split by the source. */
export const MAX_BATCH = 500;
const REQUESTS_PER_MINUTE = 600;

const quantity = z.union([z.string().trim(), z.number().finite().transform((n) => n.toString())]);
const recordSchema = z.object({
  eventId: z.string().trim().min(1).max(200),
  accountId: z.string().trim().min(1).max(64),
  meterCode: z.string().trim().min(1).max(60),
  occurredAt: z.string().trim().min(1).max(40),
  quantity,
  unit: z.string().trim().min(1).max(3),
  source: z.string().trim().max(60).optional(),
  dimensions: z.record(z.string(), z.string().max(100)).optional(),
  externalReference: z.string().trim().max(200).optional(),
  reversesEventId: z.string().trim().min(1).max(200).optional(),
});
const snapshotSchema = recordSchema.omit({ occurredAt: true, reversesEventId: true }).extend({ effectiveFrom: z.string().trim().min(1).max(40) });
const batchSchema = z.object({ records: z.array(z.unknown()).min(1).max(MAX_BATCH) });

/**
 * The usage API for source applications (spec §4.3), versioned under /api/v1. It does not use
 * the browser session: callers authenticate with an API key, and the tenant comes from the key,
 * never from the request. Documented in docs/api/usage-v1.md.
 */
@Public()
@Controller('v1/usage')
export class UsageApiController {
  private readonly limit = new UsageRateLimit(REQUESTS_PER_MINUTE);

  constructor(
    private readonly database: Database,
    private readonly clients: ApiClientsService,
    private readonly ingest: UsageIngestService,
  ) {}

  /** Consumption events: requests, minutes, messages. `?dryRun=true` validates without storing. */
  @Post('events')
  @HttpCode(200)
  async events(@Req() req: Request, @Body() body: unknown, @Query('dryRun') dryRun?: string): Promise<IngestResult> {
    return this.batch(req, body, dryRun === 'true', 'event', (raw) => {
      const r = recordSchema.safeParse(raw);
      return r.success ? { ok: r.data } : { error: r.error };
    });
  }

  /** Quantity snapshots: seats, channels, storage. The quantity holds from effectiveFrom until the next snapshot. */
  @Post('snapshots')
  @HttpCode(200)
  async snapshots(@Req() req: Request, @Body() body: unknown, @Query('dryRun') dryRun?: string): Promise<IngestResult> {
    return this.batch(req, body, dryRun === 'true', 'snapshot', (raw) => {
      const r = snapshotSchema.safeParse(raw);
      if (!r.success) return { error: r.error };
      const { effectiveFrom, ...rest } = r.data;
      return { ok: { ...rest, occurredAt: effectiveFrom } };
    });
  }

  /** The stored outcome of one record, by the event_id the source sent. */
  @Get('records/:eventId')
  async record(@Req() req: Request, @Param('eventId') eventId: string): Promise<RecordResult> {
    const caller = await this.authenticated(req);
    return this.asClient(req, caller, async () => {
      const r = await this.ingest.status(caller.source, eventId);
      if (!r) throw new NotFoundError('Usage record', eventId);
      return r;
    });
  }

  /** The meters this key may send, with their units and dimensions: lets a source check its setup. */
  @Get('meters')
  async meters(@Req() req: Request) {
    const caller = await this.authenticated(req);
    return this.asClient(req, caller, async () => {
      let q = ctx().trx.selectFrom('meter').select(['code', 'name', 'unit_code', 'mode', 'dimensions', 'price_dimension']).where('status', '=', 'active').orderBy('code');
      if (caller.allowedMeters.length) q = q.where('code', 'in', caller.allowedMeters);
      const rows = await q.execute();
      return rows.map((m) => ({ code: m.code, name: m.name, unit: m.unit_code, mode: m.mode, dimensions: m.dimensions, priceDimension: m.price_dimension }));
    });
  }

  private async batch(
    req: Request,
    body: unknown,
    dryRun: boolean,
    kind: 'event' | 'snapshot',
    parseOne: (raw: unknown) => { ok: UsageRecordInput } | { error: z.ZodError },
  ): Promise<IngestResult> {
    const caller = await this.authenticated(req);
    const parsed = batchSchema.safeParse(body);
    if (!parsed.success) throw new ValidationError(`Send {"records": [...]} with 1 to ${MAX_BATCH} records`, parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })), 'invalid_batch');

    // Records with a broken shape are answered here and never stored; the rest go to the service.
    const valid: UsageRecordInput[] = [];
    const early = new Map<number, RecordResult>();
    parsed.data.records.forEach((raw, i) => {
      const r = parseOne(raw);
      if ('ok' in r) valid.push(r.ok);
      else {
        const eventId = typeof (raw as { eventId?: unknown })?.eventId === 'string' ? (raw as { eventId: string }).eventId : `#${i}`;
        early.set(i, { eventId, status: 'rejected', errors: r.error.issues.map((x) => ({ code: 'invalid_schema', message: x.message, field: x.path.join('.') })) });
      }
    });

    const result = await this.asClient(req, caller, () => this.ingest.ingest(kind, valid, caller, dryRun));
    if (early.size === 0) return result;
    // Put the answers back in the order the records were sent.
    const results: RecordResult[] = [];
    let next = 0;
    for (let i = 0; i < parsed.data.records.length; i++) results.push(early.get(i) ?? result.results[next++]!);
    const summary = { ...result.summary, rejected: result.summary.rejected + early.size };
    return { ...result, summary, results };
  }

  private async authenticated(req: Request): Promise<UsageCaller> {
    const caller = await this.clients.authenticate(req.header('authorization'));
    this.limit.take(caller.clientId);
    return caller;
  }

  private asClient<T>(req: Request, caller: UsageCaller, fn: () => Promise<T>): Promise<T> {
    return this.database.withTenant(caller.tenantId, { type: 'api_client', id: caller.clientId }, fn, String(req.id ?? '') || undefined);
  }
}
