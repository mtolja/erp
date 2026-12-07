import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { parse } from '../common/validation.js';
import { ApprovalsService } from './approvals.service.js';

/** The approvals inbox. Role checks per kind happen in ApprovalsService. */
@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  list(@Query('status') status?: string) {
    const s = parse(z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(), status);
    return this.approvals.list(s);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.approvals.get(id);
  }

  @Post(':id/approve')
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { note } = parse(z.object({ note: z.string().max(1000).optional() }), body ?? {});
    return this.approvals.approve(id, note);
  }

  @Post(':id/reject')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { note } = parse(z.object({ note: z.string().min(1).max(1000) }), body ?? {});
    return this.approvals.reject(id, note);
  }

  @Post(':id/cancel')
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.approvals.cancel(id);
  }
}
