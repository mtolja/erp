import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { APP_CONFIG, entraConfigured, type AppConfig } from '../infra/config/config.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { EntraOidcClient, OIDC_CLIENT } from './oidc.client.js';
import { TenantTransactionInterceptor } from './tenant.interceptor.js';

@Global()
@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    {
      provide: OIDC_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) =>
        entraConfigured(c)
          ? new EntraOidcClient({
              tenantId: c.ENTRA_TENANT_ID!,
              clientId: c.ENTRA_CLIENT_ID!,
              clientSecret: c.ENTRA_CLIENT_SECRET!,
              redirectUri: `${c.APP_BASE_URL.replace(/\/$/, '')}/api/auth/callback`,
            })
          : undefined,
    },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: TenantTransactionInterceptor },
  ],
  exports: [AuthService],
})
export class AuthModule {}
