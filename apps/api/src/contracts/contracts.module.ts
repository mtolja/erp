import { Module } from '@nestjs/common';
import { ContractCharges } from './contract-charges.js';
import { ContractChangeRequests } from './contract.changes.js';
import { ContractsController } from './contracts.controller.js';
import { ContractsService } from './contracts.service.js';

@Module({
  controllers: [ContractsController],
  providers: [ContractsService, ContractChangeRequests, ContractCharges],
  exports: [ContractsService, ContractCharges],
})
export class ContractsModule {}
