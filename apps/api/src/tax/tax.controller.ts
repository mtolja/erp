import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { isIsoDate, LAUNCH_RULES, LEGAL_WORDING } from '@erp/domain';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { TaxService } from './tax.service.js';

const ruleSchema = z.object({
  id: z.string().regex(/^[A-Z0-9-]{3,60}$/),
  region: z.string().min(2).max(10),
  customerType: z.enum(['business', 'consumer']),
  serviceClasses: z.union([z.literal('*'), z.array(z.string()).min(1)]),
  category: z.enum(['S', 'AE', 'E', 'Z', 'O']),
  rate: z.string(),
  requiresValidVatId: z.boolean().optional(),
  wordingKeys: z.array(z.string()),
  exemptionCode: z.string().optional(),
  rationale: z.string().min(1),
  legalBasis: z.string().min(1),
});

@Controller('tax')
export class TaxController {
  constructor(private readonly tax: TaxService) {}

  @Roles(...READ_ALL_ROLES)
  @Get('rule-sets')
  ruleSets() {
    return this.tax.ruleSets();
  }

  /** The draft launch pack, so an owner can review and propose it as the first rule set. */
  @Roles(...READ_ALL_ROLES)
  @Get('launch-pack')
  launchPack() {
    return { rules: LAUNCH_RULES, wording: LEGAL_WORDING, scenarios: this.tax.runScenarios(LAUNCH_RULES) };
  }

  @Roles(...READ_ALL_ROLES)
  @Get('scenarios')
  async scenarios(@Query('date') date?: string) {
    const d = parse(z.string().refine(isIsoDate).optional(), date) ?? new Date().toISOString().slice(0, 10);
    const set = await this.tax.ruleSetOn(d);
    return { ruleSetVersion: set?.version ?? null, results: set ? this.tax.runScenarios(set.rules) : [] };
  }

  /** "How would this item be taxed for this customer on this date?" */
  @Roles(...READ_ALL_ROLES)
  @Get('decide')
  decide(@Query() query: unknown) {
    const q = parse(z.object({ customerId: z.string().uuid(), itemId: z.string().uuid(), date: z.string().refine(isIsoDate) }), query);
    return this.tax.decideFor(q.customerId, q.itemId, q.date);
  }

  @Roles('tax_manager', 'org_owner')
  @Post('rule-sets')
  propose(@Body() body: unknown) {
    const input = parse(
      z.object({ validFrom: z.string().refine(isIsoDate), note: z.string().trim().min(3).max(2000), rules: z.array(ruleSchema).min(1), reason: z.string().trim().min(3).max(1000) }),
      body,
    );
    return this.tax.requestPublish(input as Parameters<TaxService['requestPublish']>[0]);
  }
}
