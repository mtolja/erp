import { SetMetadata } from '@nestjs/common';

export const PUBLIC_KEY = 'auth:public';
export const ROLES_KEY = 'auth:roles';

/** Route needs no session (health, sign-in endpoints, usage API with its own key auth). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_KEY, true);

/** Route needs at least one of these roles. Without @Roles, any signed-in user may call it. */
export const Roles = (...roles: string[]): MethodDecorator & ClassDecorator => SetMetadata(ROLES_KEY, roles);

/** Roles that may read everything (auditor is read-only by design). */
export const READ_ALL_ROLES = ['org_owner', 'billing_admin', 'billing_operator', 'finance_approver', 'tax_manager', 'treasury', 'auditor'] as const;
