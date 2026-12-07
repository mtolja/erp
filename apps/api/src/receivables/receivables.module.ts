import { Module } from '@nestjs/common';
import { DeliveryModule } from '../delivery/delivery.module.js';
import { PaymentsService } from './payments.service.js';
import { ReceivablesController } from './receivables.controller.js';
import { ReceivablesService } from './receivables.service.js';
import { WhtClaimsService } from './wht-claims.service.js';

@Module({
  imports: [DeliveryModule],
  controllers: [ReceivablesController],
  providers: [ReceivablesService, PaymentsService, WhtClaimsService],
  exports: [ReceivablesService],
})
export class ReceivablesModule {}
