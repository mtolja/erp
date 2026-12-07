import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { PaymentsService } from './payments.service.js';
import { ReceivablesService, zagrebToday } from './receivables.service.js';
import { WhtClaimsService } from './wht-claims.service.js';

/** Spec §2: finance manages payment allocation; treasury and billing admins enter payments too. */
const PAYMENT_ROLES = ['finance_approver', 'treasury', 'billing_admin', 'org_owner'];
const amount = z.string().trim().regex(/^\d+(\.\d{1,2})?$/, 'An amount with up to 2 decimals, e.g. 1250.00');
const reason = z.string().trim().min(3).max(1000);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date as yyyy-mm-dd');

@Controller()
export class ReceivablesController {
  constructor(
    private readonly receivables: ReceivablesService,
    private readonly payments: PaymentsService,
    private readonly claims: WhtClaimsService,
  ) {}

  /** Open receivables, aging and the overdue worklist, as of a date (default today). */
  @Roles(...READ_ALL_ROLES)
  @Get('receivables')
  summary(@Query() query: unknown) {
    const q = parse(z.object({ asOf: isoDate.optional(), customerId: z.string().uuid().optional() }), query);
    return this.receivables.summary({ asOf: q.asOf ?? zagrebToday(), customerId: q.customerId });
  }

  /** Balance and settlements of one invoice. */
  @Roles(...READ_ALL_ROLES)
  @Get('invoices/:id/settlement')
  async settlement(@Param('id', ParseUUIDPipe) id: string) {
    return { balance: await this.receivables.balance(id), allocations: await this.payments.forInvoice(id) };
  }

  @Roles(...READ_ALL_ROLES)
  @Get('payments')
  list(@Query() query: unknown) {
    const q = parse(z.object({ customerId: z.string().uuid().optional(), unapplied: z.enum(['true', 'false']).optional().transform((v) => v === 'true') }), query);
    return this.payments.list(q);
  }

  @Roles(...PAYMENT_ROLES)
  @Post('payments')
  create(@Body() body: unknown) {
    const p = parse(
      z.object({
        customerId: z.string().uuid().nullable().default(null),
        receivedOn: isoDate,
        amount,
        currency: z.string().regex(/^[A-Z]{3}$/).default('EUR'),
        sellerBankAccountId: z.string().uuid(),
        payerName: z.string().trim().max(200).nullable().default(null),
        payerIban: z.string().trim().max(40).nullable().default(null),
        reference: z.string().trim().max(140).nullable().default(null),
        note: z.string().trim().max(1000).nullable().default(null),
      }),
      body,
    );
    return this.payments.create(p);
  }

  @Roles(...READ_ALL_ROLES)
  @Get('payments/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.get(id);
  }

  @Roles(...READ_ALL_ROLES)
  @Get('payments/:id/suggestions')
  suggestions(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.suggestions(id);
  }

  @Roles(...PAYMENT_ROLES)
  @Post('payments/:id/customer')
  async assign(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.payments.assignCustomer(id, parse(z.object({ customerId: z.string().uuid() }), body).customerId);
    return { ok: true };
  }

  @Roles(...PAYMENT_ROLES)
  @Post('payments/:id/void')
  async void(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.payments.void(id, parse(z.object({ reason }), body).reason);
    return { ok: true };
  }

  /** Allocate part of a payment to one or more invoices in one go. */
  @Roles(...PAYMENT_ROLES)
  @Post('payments/:id/allocations')
  async allocate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { allocations } = parse(z.object({ allocations: z.array(z.object({ invoiceId: z.string().uuid(), amount })).min(1).max(100) }), body);
    const ids = [];
    for (const a of allocations) ids.push((await this.payments.allocate(id, a.invoiceId, a.amount)).id);
    return { ids };
  }

  @Roles(...PAYMENT_ROLES)
  @Post('allocations/:id/reverse')
  reverse(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.payments.reverse(id, parse(z.object({ reason }), body).reason);
  }

  @Roles(...READ_ALL_ROLES)
  @Get('wht-claims')
  claimsList(@Query() query: unknown) {
    return this.claims.list(parse(z.object({ status: z.enum(['claimed', 'paid', 'disputed', 'written_off']).optional() }), query));
  }

  @Roles(...PAYMENT_ROLES)
  @Post('invoices/:id/wht-claims')
  createClaim(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const p = parse(z.object({ amount, note: z.string().trim().max(1000).nullable().default(null) }), body);
    return this.claims.create(id, p.amount, p.note);
  }

  @Roles(...PAYMENT_ROLES)
  @Post('wht-claims/:id/dispute')
  async dispute(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const p = parse(z.object({ disputed: z.boolean(), note: reason }), body);
    await this.claims.setDisputed(id, p.disputed, p.note);
    return { ok: true };
  }

  /** Ask finance to write off an open WHT claim or a small difference (e.g. bank charges). */
  @Roles(...PAYMENT_ROLES, 'billing_operator')
  @Post('invoices/:id/write-off-requests')
  writeOff(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const p = parse(z.object({ amount, whtClaimId: z.string().uuid().nullable().default(null), reason }), body);
    return this.claims.requestWriteOff({ invoiceId: id, ...p });
  }
}
