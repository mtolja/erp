import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { parse } from '../common/validation.js';
import { CustomerChangeRequests } from './customer.changes.js';
import { bankAssignmentSchema, billingAccountSchema, contactSchema, createCustomerSchema, splitProfileSchema, updateCustomerSchema } from './customers.schemas.js';
import { CustomersService } from './customers.service.js';

const EDITORS = ['billing_admin', 'billing_operator', 'org_owner'];

@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly changes: CustomerChangeRequests,
  ) {}

  @Roles(...READ_ALL_ROLES)
  @Get()
  list(@Query('search') search?: string) {
    return this.customers.list(parse(z.string().max(100).optional(), search));
  }

  @Roles(...READ_ALL_ROLES)
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.get(id);
  }

  @Roles(...EDITORS)
  @Post()
  create(@Body() body: unknown) {
    return this.customers.create(parse(createCustomerSchema, body));
  }

  @Roles(...EDITORS)
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.customers.update(id, parse(updateCustomerSchema, body));
  }

  @Roles(...EDITORS)
  @Post(':id/contacts')
  async addContact(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.customers.addContact(id, parse(contactSchema, body));
    return this.customers.get(id);
  }

  @Roles(...EDITORS)
  @Patch(':id/contacts/:contactId')
  async updateContact(@Param('id', ParseUUIDPipe) id: string, @Param('contactId', ParseUUIDPipe) contactId: string, @Body() body: unknown) {
    await this.customers.updateContact(id, contactId, parse(contactSchema, body));
    return this.customers.get(id);
  }

  @Roles(...EDITORS)
  @Delete(':id/contacts/:contactId')
  async removeContact(@Param('id', ParseUUIDPipe) id: string, @Param('contactId', ParseUUIDPipe) contactId: string) {
    await this.customers.removeContact(id, contactId);
    return this.customers.get(id);
  }

  @Roles(...EDITORS)
  @Post(':id/billing-accounts')
  async addBillingAccount(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.customers.row(id);
    await this.customers.addBillingAccount(id, parse(billingAccountSchema, body));
    return this.customers.get(id);
  }

  @Roles(...EDITORS, 'tax_manager')
  @Post(':id/vies-check')
  checkVies(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.checkVies(id);
  }

  @Roles('billing_admin', 'org_owner', 'treasury')
  @Post(':id/bank-account-requests')
  requestBankAccount(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(bankAssignmentSchema, body);
    return this.changes.requestBankAccount(id, input.bankAccountId, input.reason);
  }

  @Roles('billing_admin', 'org_owner', 'tax_manager')
  @Post(':id/split-profile-requests')
  requestSplitProfile(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(splitProfileSchema, body);
    return this.changes.requestSplitProfile(id, input.splitProfile, input.effectiveFrom, input.reason);
  }
}
