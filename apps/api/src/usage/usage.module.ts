import { Module } from '@nestjs/common';
import { ApiClientsService } from './api-clients.service.js';
import { MetersService } from './meters.service.js';
import { UsageAdminController } from './usage-admin.controller.js';
import { UsageApiController } from './usage-api.controller.js';
import { UsageCharges } from './usage-charges.js';
import { UsageIngestService } from './usage-ingest.service.js';
import { UsageRecordsService } from './usage-records.service.js';

/** Usage ingestion and rating (spec §4.3, phase 1B). The invoice run uses UsageCharges. */
@Module({
  controllers: [UsageApiController, UsageAdminController],
  providers: [ApiClientsService, MetersService, UsageIngestService, UsageRecordsService, UsageCharges],
  exports: [UsageCharges],
})
export class UsageModule {}
