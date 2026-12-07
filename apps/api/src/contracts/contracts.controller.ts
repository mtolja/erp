import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { ContractCharges } from './contract-charges.js';
import { ContractChangeRequests } from './contract.changes.js';
import { activationSchema, amendmentRequestSchema, chargeSchema, createContractSchema, discountSchema, usageLineSchema, lineSchema, monthSchema, poSchema, updateDraftSchema } from './contracts.schemas.js';
import { ContractsService } from './contracts.service.js';

const EDITORS = ['billing_admin', 'billing_operator', 'org_owner'];

@Controller('contracts')
export class ContractsController {
  constructor(
    private readonly contracts: ContractsService,
    private readonly changes: ContractChangeRequests,
    private readonly charges: ContractCharges,
  ) {}

  @Roles(...READ_ALL_ROLES)
  @Get()
  list(@Query('customerId') customerId?: string) {
    return this.contracts.list({ customerId: parse(z.string().uuid().optional(), customerId) });
  }

  @Roles(...READ_ALL_ROLES)
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.contracts.get(id);
  }

  /** What the contract would bill for a month (also works for drafts), with any problems that would block the invoice run. */
  @Roles(...READ_ALL_ROLES)
  @Get(':id/charges')
  monthCharges(@Param('id', ParseUUIDPipe) id: string, @Query('month') month: string) {
    return this.charges.forMonth(id, parse(monthSchema, month));
  }

  @Roles(...EDITORS)
  @Post()
  create(@Body() body: unknown) {
    return this.contracts.create(parse(createContractSchema, body));
  }

  @Roles(...EDITORS)
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.contracts.updateDraft(id, parse(updateDraftSchema, body));
  }

  @Roles(...EDITORS)
  @Patch(':id/po')
  setPo(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(poSchema, body);
    return this.contracts.setPo(id, input.poNumber, input.poValidTo);
  }

  @Roles(...EDITORS)
  @Post(':id/lines')
  addLine(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.contracts.addLineToDraft(id, parse(lineSchema, body));
  }

  @Roles(...EDITORS)
  @Delete(':id/lines/:childId')
  removeLine(@Param('id', ParseUUIDPipe) id: string, @Param('childId', ParseUUIDPipe) childId: string) {
    return this.contracts.removeFromDraft(id, 'contract_line', childId);
  }

  @Roles(...EDITORS)
  @Post(':id/charges')
  addCharge(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.contracts.addChargeToDraft(id, parse(chargeSchema, body));
  }

  @Roles(...EDITORS)
  @Delete(':id/charges/:childId')
  removeCharge(@Param('id', ParseUUIDPipe) id: string, @Param('childId', ParseUUIDPipe) childId: string) {
    return this.contracts.removeFromDraft(id, 'one_time_charge', childId);
  }

  @Roles(...EDITORS)
  @Post(':id/usage-lines')
  addUsage(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.contracts.addUsageToDraft(id, parse(usageLineSchema, body));
  }

  @Roles(...EDITORS)
  @Delete(':id/usage-lines/:childId')
  removeUsage(@Param('id', ParseUUIDPipe) id: string, @Param('childId', ParseUUIDPipe) childId: string) {
    return this.contracts.removeFromDraft(id, 'contract_usage_line', childId);
  }

  @Roles(...EDITORS)
  @Post(':id/discounts')
  addDiscount(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.contracts.addDiscountToDraft(id, parse(discountSchema, body));
  }

  @Roles(...EDITORS)
  @Delete(':id/discounts/:childId')
  removeDiscount(@Param('id', ParseUUIDPipe) id: string, @Param('childId', ParseUUIDPipe) childId: string) {
    return this.contracts.removeFromDraft(id, 'contract_discount', childId);
  }

  @Roles(...EDITORS)
  @Post(':id/activation-requests')
  requestActivation(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.changes.requestActivation(id, parse(activationSchema, body).reason);
  }

  @Roles(...EDITORS)
  @Post(':id/amendment-requests')
  requestAmendment(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(amendmentRequestSchema, body);
    return this.changes.requestAmendment(id, input.changes, input.reason);
  }
}
