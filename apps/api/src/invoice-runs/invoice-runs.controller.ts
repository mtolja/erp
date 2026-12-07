import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { isIsoDate } from '@erp/domain';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { monthSchema } from '../contracts/contracts.schemas.js';
import { InvoiceRunsService } from './invoice-runs.service.js';
import { InvoicesService } from './invoices.service.js';

const RUNNERS = ['billing_admin', 'billing_operator', 'org_owner'];
const date = z.string().refine(isIsoDate, 'Use a date like 2026-11-30');

@Controller()
export class InvoiceRunsController {
  constructor(
    private readonly runs: InvoiceRunsService,
    private readonly invoices: InvoicesService,
  ) {}

  @Roles(...READ_ALL_ROLES)
  @Get('invoice-runs')
  list() {
    return this.runs.list();
  }

  @Roles(...READ_ALL_ROLES)
  @Get('invoice-runs/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.runs.view(id);
  }

  @Roles(...RUNNERS)
  @Post('invoice-runs')
  create(@Body() body: unknown) {
    const input = parse(z.object({ billingMonth: monthSchema, invoiceDate: date }), body);
    return this.runs.create(input.billingMonth, input.invoiceDate);
  }

  @Roles(...RUNNERS)
  @Post('invoice-runs/:id/recalculate')
  recalculate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.runs.recalculate(id, parse(z.object({ invoiceDate: date.optional() }), body ?? {}).invoiceDate);
  }

  @Roles(...RUNNERS)
  @Post('invoice-runs/:id/cancel')
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.runs.cancel(id);
  }

  @Roles(...READ_ALL_ROLES)
  @Get('invoices/:id')
  invoice(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(id);
  }
}
