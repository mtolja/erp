import { Module } from '@nestjs/common';
import { ContractsModule } from '../contracts/contracts.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { NumberingModule } from '../numbering/numbering.module.js';
import { TemplatesModule } from '../documents/templates.module.js';
import { TaxModule } from '../tax/tax.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { InvoiceRunFinalizer } from './invoice-run.finalizer.js';
import { InvoiceSnapshotBuilder } from './invoice-snapshot.builder.js';
import { InvoiceRunBuilder } from './invoice-run.builder.js';
import { InvoiceRunsController } from './invoice-runs.controller.js';
import { InvoiceRunsService } from './invoice-runs.service.js';
import { InvoicesService } from './invoices.service.js';

@Module({
  imports: [ContractsModule, CustomersModule, TaxModule, NumberingModule, TemplatesModule, UsageModule],
  controllers: [InvoiceRunsController],
  providers: [InvoiceRunBuilder, InvoiceRunsService, InvoicesService, InvoiceSnapshotBuilder, InvoiceRunFinalizer],
  exports: [InvoiceRunsService, InvoicesService, InvoiceSnapshotBuilder],
})
export class InvoiceRunsModule {}
