import { Module } from '@nestjs/common';
import { InvoiceRunsModule } from '../invoice-runs/invoice-runs.module.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { TemplatesModule } from './templates.module.js';

@Module({ imports: [InvoiceRunsModule, TemplatesModule], controllers: [DocumentsController], providers: [DocumentsService], exports: [DocumentsService] })
export class DocumentsModule {}
