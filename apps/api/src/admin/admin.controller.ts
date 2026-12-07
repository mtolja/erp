import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AuthService } from '../auth/auth.service.js';
import { Roles } from '../auth/decorators.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { parse } from '../common/validation.js';
import { ctx } from '../infra/db/context.js';

export const GROUP_ROLE_ADD = 'auth.group_role.add';
export const GROUP_ROLE_REMOVE = 'auth.group_role.remove';

const groupRoleSchema = z.object({
  groupId: z.string().uuid(),
  roleCode: z.string().min(1),
  groupName: z.string().max(200).optional(),
  reason: z.string().min(3).max(1000),
});

/** Users, roles and the Entra group-to-role map. Map changes are maker-checker (spec §6). */
@Controller('admin')
export class AdminController {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
  ) {
    approvals.register<{ groupId: string; roleCode: string; groupName?: string }>(GROUP_ROLE_ADD, {
      approverRoles: ['org_owner'],
      validate: async (p) => {
        const role = await ctx().trx.selectFrom('role').select('code').where('code', '=', p.roleCode).executeTakeFirst();
        if (!role) throw new ValidationError(`Unknown role ${p.roleCode}`);
      },
      apply: async (p) => {
        const c = ctx();
        await c.trx
          .insertInto('entra_group_role')
          .values({ tenant_id: c.tenantId, group_id: p.groupId, role_code: p.roleCode, group_name: p.groupName ?? null })
          .onConflict((oc) => oc.doNothing())
          .execute();
        await this.audit.record({ action: 'auth.group_role.added', entityType: 'entra_group_role', entityId: `${p.groupId}:${p.roleCode}`, after: p });
      },
    });
    approvals.register<{ groupId: string; roleCode: string }>(GROUP_ROLE_REMOVE, {
      approverRoles: ['org_owner'],
      apply: async (p) => {
        await ctx().trx.deleteFrom('entra_group_role').where('group_id', '=', p.groupId).where('role_code', '=', p.roleCode).execute();
        await this.audit.record({ action: 'auth.group_role.removed', entityType: 'entra_group_role', entityId: `${p.groupId}:${p.roleCode}`, before: p });
      },
    });
  }

  @Get('roles')
  async roles() {
    return ctx().trx.selectFrom('role').selectAll().orderBy('code').execute();
  }

  @Roles('org_owner', 'auditor')
  @Get('users')
  async users() {
    return ctx()
      .trx.selectFrom('app_user')
      .select(['id', 'email', 'display_name as displayName', 'status', 'is_break_glass as isBreakGlass', 'last_login_at as lastLoginAt'])
      .orderBy('email')
      .execute();
  }

  @Roles('org_owner')
  @Post('users/:id/disable')
  async disableUser(@Param('id', ParseUUIDPipe) id: string) {
    const c = ctx();
    if (c.actor.type === 'user' && c.actor.id === id) throw new ConflictError('You cannot disable yourself');
    const user = await c.trx.selectFrom('app_user').select(['id', 'status']).where('id', '=', id).executeTakeFirst();
    if (!user) throw new NotFoundError('User', id);
    await c.trx.updateTable('app_user').set({ status: 'disabled' }).where('id', '=', id).execute();
    await c.trx.updateTable('user_session').set({ revoked_at: new Date() }).where('user_id', '=', id).where('revoked_at', 'is', null).execute();
    await this.audit.record({ action: 'user.disabled', entityType: 'app_user', entityId: id, before: { status: user.status }, after: { status: 'disabled' } });
    return { ok: true };
  }

  @Roles('org_owner', 'auditor')
  @Get('group-roles')
  async groupRoles() {
    return ctx().trx.selectFrom('entra_group_role').selectAll().orderBy('group_name').execute();
  }

  @Roles('org_owner')
  @Post('group-roles')
  async proposeGroupRole(@Body() body: unknown): Promise<ApprovalRequestView> {
    const input = parse(groupRoleSchema, body);
    return this.approvals.request({
      kind: GROUP_ROLE_ADD,
      entityType: 'entra_group_role',
      entityId: `${input.groupId}:${input.roleCode}`,
      payload: { groupId: input.groupId, roleCode: input.roleCode, ...(input.groupName ? { groupName: input.groupName } : {}) },
      reason: input.reason,
    });
  }

  @Roles('org_owner')
  @Delete('group-roles/:groupId/:roleCode')
  async proposeRemoveGroupRole(@Param('groupId') groupId: string, @Param('roleCode') roleCode: string, @Body() body: unknown): Promise<ApprovalRequestView> {
    const { reason } = parse(z.object({ reason: z.string().min(3).max(1000) }), body ?? {});
    return this.approvals.request({
      kind: GROUP_ROLE_REMOVE,
      entityType: 'entra_group_role',
      entityId: `${groupId}:${roleCode}`,
      payload: { groupId, roleCode },
      currentValue: { groupId, roleCode },
      reason,
    });
  }
}
