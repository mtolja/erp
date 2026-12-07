import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { AGGREGATIONS } from '@erp/domain';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { ApiClientsService } from './api-clients.service.js';
import { MetersService } from './meters.service.js';
import { UsageRecordsService } from './usage-records.service.js';

/** Meters and keys decide what gets billed: billing admins and owners set them up. */
const SETUP_ROLES = ['billing_admin', 'org_owner'];
/** Quarantine decisions are billing work. */
const REVIEW_ROLES = ['billing_admin', 'billing_operator', 'org_owner'];
const reason = z.string().trim().min(3).max(1000);
const slug = z.string().trim().regex(/^[a-z0-9][a-z0-9_.-]{1,59}$/, 'Lowercase letters, digits, dot, dash or underscore, e.g. vaas.requests');

const meterSchema = z.object({
  code: slug,
  name: z.string().trim().min(1).max(200),
  unitCode: z.string().trim().regex(/^[A-Z0-9]{2,3}$/, 'A UN/ECE unit code like C62, MIN or GB'),
  mode: z.enum(['event', 'snapshot']),
  aggregation: z.enum(AGGREGATIONS),
  dimensions: z.array(z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Dimension names like ai_service or channel')).max(10).default([]),
  priceDimension: z.string().trim().min(1).nullable().default(null),
  maxQuantity: z.string().trim().regex(/^\d{1,13}(\.\d{1,6})?$/).default('1000000'),
  lateAfterDays: z.number().int().min(0).max(400).default(35),
});

@Controller('usage')
export class UsageAdminController {
  constructor(
    private readonly meters: MetersService,
    private readonly clients: ApiClientsService,
    private readonly records: UsageRecordsService,
  ) {}

  // ---- meters

  @Roles(...READ_ALL_ROLES)
  @Get('meters')
  listMeters() {
    return this.meters.list();
  }

  @Roles(...SETUP_ROLES)
  @Post('meters')
  createMeter(@Body() body: unknown) {
    return this.meters.create(parse(meterSchema, body));
  }

  /** Link a meter (and a value of its price dimension) to a usage item; itemId null removes the link. */
  @Roles(...SETUP_ROLES)
  @Post('meters/:id/items')
  setItem(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const p = parse(z.object({ dimensionValue: z.string().trim().max(100).default(''), itemId: z.string().uuid().nullable() }), body);
    return this.meters.setItem(id, p.dimensionValue, p.itemId);
  }

  @Roles(...SETUP_ROLES)
  @Post('meters/:id/retire')
  retire(@Param('id', ParseUUIDPipe) id: string) {
    return this.meters.retire(id);
  }

  // ---- API keys

  @Roles(...SETUP_ROLES)
  @Get('api-clients')
  listClients() {
    return this.clients.list();
  }

  /** Returns the key once; it cannot be shown again. */
  @Roles(...SETUP_ROLES)
  @Post('api-clients')
  createClient(@Body() body: unknown) {
    const p = parse(
      z.object({
        name: z.string().trim().min(1).max(200),
        source: slug,
        allowedMeters: z.array(slug).max(50).default([]),
        expiresAt: z.string().datetime({ offset: true }).nullable().default(null),
      }),
      body,
    );
    return this.clients.create(p);
  }

  @Roles(...SETUP_ROLES)
  @Post('api-clients/:id/revoke')
  async revoke(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.clients.revoke(id, parse(z.object({ reason }), body).reason);
    return { ok: true };
  }

  // ---- records, quarantine, reconciliation

  @Roles(...READ_ALL_ROLES)
  @Get('records')
  listRecords(@Query() query: unknown) {
    const q = parse(
      z.object({
        state: z.enum(['accepted', 'quarantined', 'rejected']).optional(),
        source: z.string().optional(),
        meterCode: z.string().optional(),
        accountCode: z.string().optional(),
        eventId: z.string().optional(),
        billed: z.enum(['true', 'false']).optional().transform((v) => (v === undefined ? undefined : v === 'true')),
        limit: z.coerce.number().int().min(1).max(1000).default(200),
      }),
      query,
    );
    return this.records.list(q);
  }

  @Roles(...READ_ALL_ROLES)
  @Get('reconciliation')
  reconciliation(@Query() query: unknown) {
    return this.records.reconciliation(parse(z.object({ months: z.coerce.number().int().min(1).max(24).default(3) }), query).months);
  }

  @Roles(...REVIEW_ROLES)
  @Post('records/:id/release')
  async release(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.records.release(id, parse(z.object({ reason }), body).reason);
    return { ok: true };
  }

  @Roles(...REVIEW_ROLES)
  @Post('records/:id/reject')
  async reject(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.records.reject(id, parse(z.object({ reason }), body).reason);
    return { ok: true };
  }

  @Roles(...REVIEW_ROLES)
  @Post('records/:id/replay')
  replay(@Param('id', ParseUUIDPipe) id: string) {
    return this.records.replay(id);
  }
}
