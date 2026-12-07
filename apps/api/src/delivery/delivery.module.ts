import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module.js';
import { APP_CONFIG, type AppConfig } from '../infra/config/config.js';
import { DeliveryController } from './delivery.controller.js';
import { DeliveryRouter } from './delivery.router.js';
import { MerHttpClient } from './mer/mer-http.client.js';
import { MerMockClient } from './mer/mer-mock.client.js';
import { MER_CLIENT, MerService } from './mer/mer.service.js';
import type { MerClient } from './mer/mer.types.js';
import { OutboxService } from './outbox/outbox.service.js';
import { OutboxWorker } from './outbox/outbox.worker.js';

/** The MER client follows MER_MODE: a local simulation until real credentials are configured. */
export function merClientFor(c: AppConfig): MerClient {
  if (c.MER_MODE === 'mock') return new MerMockClient();
  return new MerHttpClient(c.MER_MODE, { Username: c.MER_USERNAME!, Password: c.MER_PASSWORD!, CompanyId: c.MER_COMPANY_ID!, CompanyBu: c.MER_COMPANY_BU, SoftwareId: c.MER_SOFTWARE_ID! }, c.MER_TIMEOUT_MS);
}

@Module({
  imports: [DocumentsModule],
  controllers: [DeliveryController],
  providers: [{ provide: MER_CLIENT, inject: [APP_CONFIG], useFactory: merClientFor }, OutboxWorker, OutboxService, DeliveryRouter, MerService],
  exports: [OutboxWorker, OutboxService, MerService],
})
export class DeliveryModule {}
