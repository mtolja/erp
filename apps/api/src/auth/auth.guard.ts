import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { AppError, ForbiddenError } from '../common/errors.js';
import { AuthService } from './auth.service.js';
import { SESSION_COOKIE } from './auth.types.js';
import { PUBLIC_KEY, ROLES_KEY } from './decorators.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard: resolves the session cookie, enforces CSRF on state-changing requests, and checks
 * @Roles. Authorization is server-side for every route (spec §6); the default is deny.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const token = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    const auth = token ? await this.auth.resolve(token) : null;
    if (!auth) throw new AppError('unauthenticated', 'Sign in required', 401);

    if (!SAFE_METHODS.has(req.method)) {
      const header = req.header('x-csrf-token') ?? '';
      const a = Buffer.from(header);
      const b = Buffer.from(auth.csrfToken);
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ForbiddenError('Missing or invalid CSRF token', 'csrf');
    }

    const required = this.reflector.getAllAndOverride<string[] | undefined>(ROLES_KEY, targets);
    if (required && !required.some((r) => auth.roles.includes(r))) {
      throw new ForbiddenError(`This action needs one of the roles: ${required.join(', ')}`, 'missing_role');
    }
    req.auth = auth;
    return true;
  }
}
