import { Module } from '@nestjs/common';
import { DeliveryModule } from '../delivery/delivery.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { BookkeeperService } from './bookkeeper.service.js';
import { ComplianceController } from './compliance.controller.js';
import { ComplianceService } from './compliance.service.js';

/** Compliance calendar, month-end check and close, and the bookkeeper package (phase 1E). */
@Module({
  imports: [DeliveryModule, DocumentsModule],
  controllers: [ComplianceController],
  providers: [ComplianceService, BookkeeperService],
})
export class ComplianceModule {}
