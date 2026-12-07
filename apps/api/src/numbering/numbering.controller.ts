import { Body, Controller, Get, Post } from '@nestjs/common';
import { isIsoDate } from '@erp/domain';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { NumberingService } from './numbering.service.js';

@Controller('settings/numbering')
export class NumberingController {
  constructor(private readonly numbering: NumberingService) {}

  @Roles(...READ_ALL_ROLES)
  @Get()
  get() {
    return this.numbering.history();
  }

  @Roles('tax_manager', 'org_owner', 'billing_admin')
  @Post('requests')
  request(@Body() body: unknown) {
    const input = parse(
      z.object({
        validFrom: z.string().refine(isIsoDate, 'Use a date like 2027-01-01'),
        numberFormat: z.string().trim().min(5).max(60),
        premises: z.string().trim().min(1).max(20),
        device: z.string().trim().min(1).max(20),
        referenceModel: z.string().trim().default('HR00'),
        referenceFormat: z.string().trim().min(4).max(40),
        reason: z.string().trim().min(3).max(1000),
      }),
      body,
    );
    return this.numbering.requestChange(input);
  }
}
