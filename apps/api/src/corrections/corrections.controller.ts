import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { CorrectionsService, type CorrectionPayload } from './corrections.service.js';

/** Who may ask for a correction; a finance approver or owner then approves it. */
const REQUESTERS = ['billing_admin', 'billing_operator', 'finance_approver', 'org_owner'];

const decimal = z.string().trim().regex(/^\d+(\.\d+)?$/, 'A positive number, e.g. 3 or 49.90');
const requestSchema = z.union([
  z.object({ action: z.literal('storno'), scope: z.literal('full'), reason: z.string().trim().min(3).max(1000) }),
  z.object({ action: z.literal('storno'), scope: z.literal('partial'), lines: z.array(z.object({ lineId: z.string().uuid(), quantity: decimal })).min(1), reason: z.string().trim().min(3).max(1000) }),
  z.object({ action: z.literal('credit_note'), lines: z.array(z.object({ lineId: z.string().uuid(), amount: decimal })).min(1), reason: z.string().trim().min(3).max(1000) }),
  z.object({ action: z.literal('reissue'), reason: z.string().trim().min(3).max(1000) }),
]);

@Controller('invoices/:id/corrections')
export class CorrectionsController {
  constructor(private readonly corrections: CorrectionsService) {}

  /** Linked documents and what is still correctable per line. */
  @Roles(...READ_ALL_ROLES)
  @Get()
  forInvoice(@Param('id', ParseUUIDPipe) id: string) {
    return this.corrections.forInvoice(id);
  }

  /** Ask for a storno (full or partial), a credit note or a cancel-and-reissue. */
  @Roles(...REQUESTERS)
  @Post()
  request(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason, ...rest } = parse(requestSchema, body);
    return this.corrections.request({ ...rest, invoiceId: id } as CorrectionPayload, reason);
  }
}
