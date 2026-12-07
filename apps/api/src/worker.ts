import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { EmailDeliveryService } from './delivery/email/email-delivery.service.js';
import { MerService } from './delivery/mer/mer.service.js';
import { OutboxWorker } from './delivery/outbox/outbox.worker.js';
import { MerInboxService } from './payables/mer-inbox.service.js';
import { loadConfig } from './infra/config/config.js';
import { Database } from './infra/db/database.js';

/**
 * Background worker (systemd unit erp-worker): the same code as the API, without HTTP. It works
 * through the outbox: routing issued invoices, sending to MER, status checks, reconciliation, invoice email,
 * the print queue, the bounce mailbox, the MER inbox of supplier invoices and rejection reports.
 * Stop it with SIGTERM; a job in progress keeps its lease and is picked up again if interrupted.
 */
async function main(): Promise<void> {
  if (process.env.NODE_ENV !== 'production' && existsSync('.env')) process.loadEnvFile('.env');
  const config = loadConfig();
  if (!config.TENANT_ID) throw new Error('TENANT_ID is required for the worker');
  const app = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  const database = app.get(Database);
  const tx = <T>(fn: () => Promise<T>) => database.withTenant(config.TENANT_ID!, { type: 'system', id: null }, () => fn());
  await app.get(MerService).ensureReconcileScheduled(tx);
  await app.get(EmailDeliveryService).ensureBouncePollScheduled(tx);
  await app.get(MerInboxService).ensureInboxPollScheduled(tx);
  app.get(OutboxWorker).start();
}

void main();
