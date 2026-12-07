import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { AuditService } from './audit.service.js';

/** History of one record, shown on detail screens and used when troubleshooting. */
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Roles(...READ_ALL_ROLES)
  @Get()
  history(@Query() query: unknown) {
    const q = parse(z.object({ entityType: z.string().min(1).max(50), entityId: z.string().min(1).max(200) }), query);
    return this.audit.history(q.entityType, q.entityId);
  }

  @Roles('org_owner', 'auditor')
  @Get('verify')
  async verify() {
    const brokenAt = await this.audit.verifyChain();
    return { intact: brokenAt === null, brokenAt };
  }
}
