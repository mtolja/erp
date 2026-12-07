import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module.js';
import { APP_CONFIG, type AppConfig } from '../infra/config/config.js';
import { DeliveryController } from './delivery.controller.js';
import { DeliveryRouter } from './delivery.router.js';
import { BOUNCE_MAILBOX, bounceMailboxFor } from './email/bounce-mailbox.js';
import { EmailDeliveryService } from './email/email-delivery.service.js';
import { EmailSettingsService } from './email/email-settings.service.js';
import { EmailController } from './email/email.controller.js';
import { MAIL_TRANSPORT, mailTransportFor } from './email/mail.transport.js';
import { MerHttpClient } from './mer/mer-http.client.js';
import { MerMockClient } from './mer/mer-mock.client.js';
import { MerPaymentReporter } from './mer/mer-payment.reporter.js';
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
  controllers: [DeliveryController, EmailController],
  providers: [
    { provide: MER_CLIENT, inject: [APP_CONFIG], useFactory: merClientFor },
    { provide: MAIL_TRANSPORT, inject: [APP_CONFIG], useFactory: mailTransportFor },
    { provide: BOUNCE_MAILBOX, inject: [APP_CONFIG], useFactory: bounceMailboxFor },
    OutboxWorker,
    OutboxService,
    DeliveryRouter,
    MerService,
    MerPaymentReporter,
    EmailSettingsService,
    EmailDeliveryService,
  ],
  exports: [OutboxWorker, OutboxService, MerService, EmailDeliveryService, EmailSettingsService, MER_CLIENT, MAIL_TRANSPORT],
})
export class DeliveryModule {}
