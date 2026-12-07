import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../../auth/decorators.js';
import { parse } from '../../common/validation.js';
import { EmailDeliveryService } from './email-delivery.service.js';
import { EmailSettingsService, emailSettingsSchema, emailTemplateSchema } from './email-settings.service.js';

const OPERATORS = ['billing_admin', 'billing_operator', 'org_owner'];
const SETTINGS_EDITORS = ['billing_admin', 'org_owner'];
const reason = z.string().trim().min(3).max(500);

/** Invoice email and post: sender settings, templates, attempts, follow-up and the print queue. */
@Controller()
export class EmailController {
  constructor(
    private readonly delivery: EmailDeliveryService,
    private readonly settings: EmailSettingsService,
  ) {}

  @Roles(...READ_ALL_ROLES)
  @Get('settings/email')
  async getSettings() {
    return { mode: this.delivery.mode, sender: await this.settings.settings(), ...(await this.settings.templates()) };
  }

  /** Propose a new sender (From, Reply-To, BCC); a second person approves it under Approvals. */
  @Roles(...SETTINGS_EDITORS)
  @Post('settings/email/requests')
  requestSettingsChange(@Body() body: unknown) {
    return this.settings.requestSettingsChange(parse(emailSettingsSchema.extend({ reason }), body));
  }

  @Roles(...SETTINGS_EDITORS)
  @Put('settings/email/templates')
  saveTemplate(@Body() body: unknown) {
    return this.settings.saveTemplate(parse(emailTemplateSchema, body));
  }

  /** Email and post attempts; followUp=true lists the undelivered ones that need a person. */
  @Roles(...READ_ALL_ROLES)
  @Get('delivery/attempts')
  async attempts(@Query() query: unknown) {
    const q = parse(
      z.object({
        state: z.enum(['queued', 'sent', 'delayed', 'bounced', 'failed', 'to_print', 'printed']).optional(),
        channel: z.enum(['email', 'post']).optional(),
        invoiceId: z.string().uuid().optional(),
        followUp: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
      }),
      query,
    );
    return { mode: this.delivery.mode, attempts: await this.delivery.list(q) };
  }

  @Roles(...OPERATORS)
  @Post('invoices/:id/email')
  resend(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.delivery.resend(id, parse(z.object({ reason, recipients: z.array(z.string().trim().toLowerCase().email()).min(1).max(10).optional() }), body));
  }

  @Roles(...OPERATORS)
  @Post('invoices/:id/post')
  sendByPost(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.delivery.sendByPost(id, parse(z.object({ reason }), body).reason);
  }

  @Roles(...OPERATORS)
  @Post('delivery/attempts/:id/printed')
  async printed(@Param('id', ParseUUIDPipe) id: string) {
    await this.delivery.markPrinted(id);
    return { ok: true };
  }

  @Roles(...OPERATORS)
  @Post('delivery/attempts/:id/bounced')
  async bounced(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.delivery.markBounced(id, parse(z.object({ reason }), body).reason);
    return { ok: true };
  }

  @Roles(...OPERATORS)
  @Post('delivery/attempts/:id/resolve')
  async resolve(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.delivery.resolve(id, parse(z.object({ resolution: reason }), body).resolution);
    return { ok: true };
  }
}
