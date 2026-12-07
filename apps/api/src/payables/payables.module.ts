import { Module } from '@nestjs/common';
import { DeliveryModule } from '../delivery/delivery.module.js';
import { MerInboxService } from './mer-inbox.service.js';
import { PayablesController } from './payables.controller.js';
import { SupplierInvoicesService } from './supplier-invoices.service.js';
import { SuppliersService } from './suppliers.service.js';

/** Suppliers and received supplier invoices (Ulazni računi), phase 1C. */
@Module({
  imports: [DeliveryModule],
  controllers: [PayablesController],
  providers: [SuppliersService, SupplierInvoicesService, MerInboxService],
  exports: [MerInboxService],
})
export class PayablesModule {}
