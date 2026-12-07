import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { SERVICE_CLASSES, UNIT_CODES } from '@erp/domain';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { CatalogChangeRequests } from './catalog.changes.js';
import { activateSchema, classificationChangeSchema, createItemSchema, kpdSchema, priceSchema, retireSchema, updateItemSchema } from './catalog.schemas.js';
import { CatalogService } from './catalog.service.js';

const EDITORS = ['billing_admin', 'org_owner'];

@Controller('catalog')
export class CatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly changes: CatalogChangeRequests,
  ) {}

  /** Vocabulary for forms: service classes and units. */
  @Get('vocabulary')
  vocabulary() {
    return { serviceClasses: SERVICE_CLASSES, unitCodes: UNIT_CODES };
  }

  @Roles(...READ_ALL_ROLES)
  @Get('items')
  list(@Query() query: unknown) {
    const f = parse(z.object({ search: z.string().max(100).optional(), status: z.enum(['draft', 'active', 'retired']).optional() }), query);
    return this.catalog.list(f);
  }

  @Roles(...READ_ALL_ROLES)
  @Get('items/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.get(id);
  }

  @Roles(...EDITORS)
  @Post('items')
  create(@Body() body: unknown) {
    return this.catalog.create(parse(createItemSchema, body));
  }

  @Roles(...EDITORS)
  @Patch('items/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.catalog.update(id, parse(updateItemSchema, body));
  }

  @Roles(...EDITORS)
  @Post('items/:id/retire')
  retire(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(retireSchema, body);
    return this.catalog.retire(id, input.activeTo, input.reason);
  }

  @Roles(...EDITORS)
  @Post('items/:id/activation-requests')
  requestActivation(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(activateSchema, body);
    return this.changes.requestActivation(id, input.activeFrom, input.reason);
  }

  @Roles(...EDITORS, 'tax_manager')
  @Post('items/:id/classification-requests')
  requestClassification(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason, ...change } = parse(classificationChangeSchema, body);
    return this.changes.requestClassification(id, change, reason);
  }

  @Roles(...EDITORS)
  @Post('items/:id/price-requests')
  requestPrice(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.changes.requestPrice(id, parse(priceSchema, body));
  }

  @Roles(...EDITORS, 'tax_manager')
  @Post('items/:id/kpd-requests')
  requestKpd(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.changes.requestKpd(id, parse(kpdSchema, body));
  }
}
