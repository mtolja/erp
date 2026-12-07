import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public, READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { BookkeeperService } from './bookkeeper.service.js';
import { ComplianceService } from './compliance.service.js';

const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'A month as yyyy-mm');
const reason = z.string().trim().min(3).max(1000);
/** Finance closes the month; the tax/compliance owner may too. */
const CLOSERS = ['finance_approver', 'tax_manager', 'org_owner'];
/** Who looks after the calendar's one-off dates. */
const CALENDAR_EDITORS = ['tax_manager', 'finance_approver', 'org_owner'];
/** Who prepares and sends the bookkeeper package. */
const PACKAGE_ROLES = ['finance_approver', 'tax_manager', 'treasury', 'org_owner'];

@Controller()
export class ComplianceController {
  constructor(
    private readonly compliance: ComplianceService,
    private readonly bookkeeper: BookkeeperService,
  ) {}

  // ------------------------------------------------------------------ calendar

  @Roles(...READ_ALL_ROLES)
  @Get('compliance/calendar')
  calendar(@Query() query: unknown) {
    const q = parse(z.object({ from: period, to: period }), query);
    return this.compliance.calendar(q.from, q.to);
  }

  @Roles(...CALENDAR_EDITORS)
  @Post('compliance/events')
  addEvent(@Body() body: unknown) {
    const e = parse(
      z.object({
        titleHr: z.string().trim().min(3).max(200),
        titleEn: z.string().trim().min(3).max(200),
        category: z.enum(['regulatory', 'tax', 'mer', 'internal']),
        dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date as yyyy-mm-dd'),
        note: z.string().trim().max(2000).nullable().default(null),
      }),
      body,
    );
    return this.compliance.addEvent(e);
  }

  @Roles(...CALENDAR_EDITORS)
  @Post('compliance/events/:id/done')
  async eventDone(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.compliance.markEventDone(id, parse(z.object({ note: z.string().trim().max(2000).nullable().default(null) }), body ?? {}).note);
    return { done: true };
  }

  // ------------------------------------------------------------------ month-end

  @Roles(...READ_ALL_ROLES)
  @Get('compliance/periods/:period')
  status(@Param('period') p: string) {
    return this.compliance.status(parse(period, p));
  }

  @Roles(...CLOSERS)
  @Post('compliance/periods/:period/close')
  close(@Param('period') p: string, @Body() body: unknown) {
    const b = parse(z.object({ note: z.string().trim().max(2000).nullable().default(null) }), body ?? {});
    return this.compliance.close(parse(period, p), b.note || null);
  }

  @Roles('org_owner')
  @Post('compliance/periods/:period/reopen')
  reopen(@Param('period') p: string, @Body() body: unknown) {
    return this.compliance.reopen(parse(period, p), parse(z.object({ reason }), body).reason);
  }

  // ------------------------------------------------------------------ bookkeeper

  @Roles(...READ_ALL_ROLES)
  @Get('bookkeeper/settings')
  settings() {
    return this.bookkeeper.settings();
  }

  /** The recipient takes effect when a finance approver approves it. */
  @Roles(...PACKAGE_ROLES)
  @Put('bookkeeper/settings')
  requestSettings(@Body() body: unknown) {
    const s = parse(
      z.object({
        recipientName: z.string().trim().min(2).max(100),
        recipientEmail: z.string().trim().toLowerCase().email(),
        linkValidDays: z.number().int().min(1).max(60).default(14),
        reason,
      }),
      body,
    );
    return this.bookkeeper.requestSettingsChange(s);
  }

  @Roles(...READ_ALL_ROLES)
  @Get('bookkeeper/packages')
  packages(@Query() query: unknown) {
    return this.bookkeeper.list(parse(z.object({ period: period.optional() }), query).period);
  }

  @Roles(...PACKAGE_ROLES)
  @Post('bookkeeper/packages')
  prepare(@Body() body: unknown) {
    return this.bookkeeper.prepare(parse(z.object({ period }), body).period);
  }

  @Roles(...PACKAGE_ROLES, 'auditor')
  @Get('bookkeeper/packages/:id/file')
  async file(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.bookkeeper.file(id);
    res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`);
    return new StreamableFile(f.bytes, { type: 'application/zip' });
  }

  @Roles(...PACKAGE_ROLES)
  @Post('bookkeeper/packages/:id/send')
  send(@Param('id', ParseUUIDPipe) id: string) {
    return this.bookkeeper.send(id);
  }

  /** The emailed link. The secret in the URL is the credential; downloads are logged. */
  @Public()
  @Get('bookkeeper/download/:token')
  async download(@Param('token') token: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const f = await this.bookkeeper.downloadByToken(token, { ip: req.ip ?? null, userAgent: req.headers['user-agent'] ?? null });
    res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return new StreamableFile(f.bytes, { type: 'application/zip' });
  }
}
