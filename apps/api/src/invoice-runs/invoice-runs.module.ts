import { Module } from '@nestjs/common';
import { ContractsModule } from '../contracts/contracts.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { NumberingModule } from '../numbering/numbering.module.js';
import { TaxModule } from '../tax/tax.module.js';
import { InvoiceRunFinalizer } from './invoice-run.finalizer.js';
import { InvoiceRunBuilder } from './invoice-run.builder.js';
import { InvoiceRunsController } from './invoice-runs.controller.js';
import { InvoiceRunsService } from './invoice-runs.service.js';
import { InvoicesService } from './invoices.service.js';

@Module({
  imports: [ContractsModule, CustomersModule, TaxModule, NumberingModule],
  controllers: [InvoiceRunsController],
  providers: [InvoiceRunBuilder, InvoiceRunsService, InvoicesService, InvoiceRunFinalizer],
  exports: [InvoiceRunsService, InvoicesService],
})
export class InvoiceRunsModule {}
