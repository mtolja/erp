import { Module } from '@nestjs/common';
import { CatalogChangeRequests } from './catalog.changes.js';
import { CatalogController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';

@Module({
  controllers: [CatalogController],
  providers: [CatalogService, CatalogChangeRequests],
  exports: [CatalogService],
})
export class CatalogModule {}
