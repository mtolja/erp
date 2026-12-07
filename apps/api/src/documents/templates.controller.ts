import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { ValidationError } from '../common/errors.js';
import { parse } from '../common/validation.js';
import { DocumentTemplatesService } from './document-templates.service.js';
import { templateChangeSchema } from './template-settings.js';

const TEMPLATE_EDITORS = ['billing_admin', 'org_owner'];

@Controller()
export class TemplatesController {
  constructor(private readonly templates: DocumentTemplatesService) {}

  @Roles(...READ_ALL_ROLES)
  @Get('settings/document-template')
  get() {
    return this.templates.history();
  }

  /** A new version takes effect when the tax-compliance owner approves it. */
  @Roles(...TEMPLATE_EDITORS)
  @Post('settings/document-template/requests')
  request(@Body() body: unknown) {
    return this.templates.requestChange(parse(templateChangeSchema.extend({ reason: z.string().trim().min(3).max(1000) }), body));
  }

  /** Upload a logo: the body is the PNG or JPEG file itself, with its Content-Type. */
  @Roles(...TEMPLATE_EDITORS)
  @Post('settings/document-assets')
  upload(@Req() req: Request, @Headers('x-file-name') fileName: string | undefined) {
    if (!Buffer.isBuffer(req.body)) throw new ValidationError('Send the image as the request body with Content-Type image/png or image/jpeg', undefined, 'asset_type');
    return this.templates.uploadAsset(req.body, decodeURIComponent(fileName ?? ''));
  }

  @Roles(...READ_ALL_ROLES)
  @Get('settings/document-assets/:sha256')
  async asset(@Param('sha256') sha256: string, @Res({ passthrough: true }) res: Response) {
    const a = await this.templates.asset(parse(z.string().regex(/^[0-9a-f]{64}$/, 'Not an asset id'), sha256));
    // Content-addressed, so it can never change.
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    return new StreamableFile(a.bytes, { type: a.mediaType });
  }

  @Roles('billing_admin', 'billing_operator', 'org_owner')
  @Put('customers/:id/document-layout')
  setCustomerLayout(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { layout } = parse(z.object({ layout: z.enum(['classic', 'modern', 'compact']).nullable() }), body);
    return this.templates.setCustomerLayout(id, layout);
  }
}
