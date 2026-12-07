import { Module } from '@nestjs/common';
import { TemplatesModule } from '../documents/templates.module.js';
import { InvoiceRunsModule } from '../invoice-runs/invoice-runs.module.js';
import { NumberingModule } from '../numbering/numbering.module.js';
import { CorrectionsController } from './corrections.controller.js';
import { CorrectionsService } from './corrections.service.js';

@Module({
  imports: [InvoiceRunsModule, NumberingModule, TemplatesModule],
  controllers: [CorrectionsController],
  providers: [CorrectionsService],
  exports: [CorrectionsService],
})
export class CorrectionsModule {}
