import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { isCurrencyCode } from '@erp/domain';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { BankAccountsService } from './bank-accounts.service.js';

@Controller('bank-accounts')
export class BankAccountsController {
  constructor(private readonly accounts: BankAccountsService) {}

  @Roles(...READ_ALL_ROLES)
  @Get()
  list() {
    return this.accounts.list();
  }

  @Roles('org_owner', 'finance_approver', 'treasury')
  @Post('requests')
  requestAdd(@Body() body: unknown) {
    const input = parse(
      z.object({
        bank: z.enum(['PBZ', 'ERSTE']),
        iban: z.string().min(15).max(40),
        currency: z.string().refine(isCurrencyCode).default('EUR'),
        label: z.string().trim().min(2).max(100),
        reason: z.string().trim().min(3).max(1000),
      }),
      body,
    );
    return this.accounts.requestAdd(input);
  }

  @Roles('org_owner', 'finance_approver', 'treasury')
  @Post(':id/deactivation-requests')
  requestDeactivate(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(1000) }), body);
    return this.accounts.requestDeactivate(id, reason);
  }
}
