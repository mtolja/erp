import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { EmailDeliveryService } from './email/email-delivery.service.js';
import { MerService } from './mer/mer.service.js';
import { OutboxService } from './outbox/outbox.service.js';

const OPERATORS = ['billing_admin', 'billing_operator', 'org_owner'];

@Controller()
export class DeliveryController {
  constructor(
    private readonly mer: MerService,
    private readonly outbox: OutboxService,
    private readonly email: EmailDeliveryService,
  ) {}

  /** Outbound MER documents with their state (screen "MER out / in"). */
  @Roles(...READ_ALL_ROLES)
  @Get('delivery/mer')
  async list(@Query() query: unknown) {
    const q = parse(z.object({ state: z.enum(['queued', 'blocked', 'sending', 'sent', 'delivered', 'ereporting', 'failed']).optional() }), query);
    return { mode: this.mer.mode, documents: await this.mer.list(q) };
  }

  @Roles(...READ_ALL_ROLES)
  @Get('invoices/:id/delivery')
  async forInvoice(@Param('id', ParseUUIDPipe) id: string) {
    return { ...(await this.mer.forInvoice(id)), attempts: await this.email.list({ invoiceId: id }) };
  }

  @Roles(...OPERATORS)
  @Post('delivery/mer/:invoiceId/resend')
  resend(@Param('invoiceId', ParseUUIDPipe) invoiceId: string, @Body() body: unknown) {
    return this.mer.resend(invoiceId, parse(z.object({ reason: z.string().trim().min(3).max(500) }), body).reason);
  }

  @Roles(...READ_ALL_ROLES)
  @Get('delivery/mer/reconciliations')
  reconciliations() {
    return this.mer.reconciliations();
  }

  /** Compare with MER now instead of waiting for the hourly run (the worker does it). */
  @Roles(...OPERATORS)
  @Post('delivery/mer/reconcile')
  reconcile() {
    return this.mer.requestReconcile();
  }

  @Roles(...READ_ALL_ROLES)
  @Get('delivery/outbox')
  jobs(@Query() query: unknown) {
    return this.outbox.list(parse(z.object({ state: z.enum(['pending', 'dead', 'done']).optional(), aggregateId: z.string().uuid().optional() }), query));
  }

  @Roles('billing_admin', 'org_owner')
  @Post('delivery/outbox/:id/retry')
  async retry(@Param('id') id: string) {
    await this.outbox.retry(parse(z.string().regex(/^\d+$/, 'Not a job id'), id));
    return { ok: true };
  }
}
