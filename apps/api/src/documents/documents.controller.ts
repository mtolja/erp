import { Controller, Get, Param, ParseUUIDPipe, Query, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { DocumentsService } from './documents.service.js';

@Controller('invoices/:id')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  /** The invoice PDF. `?layout=` tries another layout, on previews only; `?download=1` saves instead of opening. */
  @Roles(...READ_ALL_ROLES)
  @Get('pdf')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Query() query: unknown, @Res({ passthrough: true }) res: Response) {
    const q = parse(z.object({ layout: z.enum(['classic', 'modern', 'compact']).optional(), download: z.enum(['0', '1']).optional() }), query);
    const pdf = await this.documents.invoicePdf(id, { layout: q.layout });
    res.setHeader('Cache-Control', 'private, no-store');
    if (pdf.artifact) res.setHeader('X-Document-SHA256', pdf.artifact.sha256);
    return new StreamableFile(pdf.bytes, { type: 'application/pdf', disposition: `${q.download === '1' ? 'attachment' : 'inline'}; filename="${pdf.fileName}"` });
  }

  /** The Croatian e-invoice (UBL 2.1 XML) as it is, or will be, sent to MER. */
  @Roles(...READ_ALL_ROLES)
  @Get('ubl')
  async ubl(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const u = await this.documents.invoiceUbl(id);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Document-SHA256', u.sha256);
    return new StreamableFile(u.xml, { type: 'application/xml; charset=utf-8', disposition: `attachment; filename="${u.fileName}"` });
  }

  @Roles(...READ_ALL_ROLES)
  @Get('e-invoice-check')
  eInvoiceCheck(@Param('id', ParseUUIDPipe) id: string) {
    return this.documents.eInvoiceProblems(id);
  }

  @Roles(...READ_ALL_ROLES)
  @Get('documents')
  artifacts(@Param('id', ParseUUIDPipe) id: string) {
    return this.documents.artifacts(id);
  }
}
