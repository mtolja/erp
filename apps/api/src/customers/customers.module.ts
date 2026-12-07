import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../infra/config/config.js';
import { CustomerChangeRequests } from './customer.changes.js';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';
import { EuViesClient, OfflineViesClient, VIES_CLIENT } from './vies.client.js';

@Module({
  controllers: [CustomersController],
  providers: [
    CustomersService,
    CustomerChangeRequests,
    { provide: VIES_CLIENT, inject: [APP_CONFIG], useFactory: (c: AppConfig) => (c.VIES_ENABLED ? new EuViesClient() : new OfflineViesClient()) },
  ],
  exports: [CustomersService],
})
export class CustomersModule {}
