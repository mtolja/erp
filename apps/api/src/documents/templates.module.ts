import { Module } from '@nestjs/common';
import { DocumentTemplatesService } from './document-templates.service.js';
import { TemplatesController } from './templates.controller.js';

/** Template settings and logos. Separate from DocumentsModule so invoice issuing can use it without a cycle. */
@Module({ controllers: [TemplatesController], providers: [DocumentTemplatesService], exports: [DocumentTemplatesService] })
export class TemplatesModule {}
