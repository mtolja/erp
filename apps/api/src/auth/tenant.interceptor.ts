import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { from, lastValueFrom, type Observable } from 'rxjs';
import { Database } from '../infra/db/database.js';

/**
 * Runs every authenticated request in one tenant-scoped transaction, so services read the tenant
 * and actor from context (never from the request body) and a failure rolls everything back,
 * including its audit entries.
 */
@Injectable()
export class TenantTransactionInterceptor implements NestInterceptor {
  constructor(private readonly database: Database) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    const auth = req.auth;
    if (!auth) return next.handle();
    const correlationId = String(req.id ?? '') || undefined;
    return from(
      this.database.withTenant(
        auth.tenantId,
        { type: 'user', id: auth.userId, roles: auth.roles },
        () => lastValueFrom(next.handle(), { defaultValue: undefined }),
        correlationId,
      ),
    );
  }
}
