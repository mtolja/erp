import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { ConfigModule } from './infra/config/config.module.js';
import { HealthController } from './health/health.controller.js';
import { DbModule } from './infra/db/db.module.js';
import { AuditModule } from './audit/audit.module.js';
import { ApprovalsModule } from './approvals/approvals.module.js';
import { ApprovalsController } from './approvals/approvals.controller.js';
import { AuthModule } from './auth/auth.module.js';
import { AdminController } from './admin/admin.controller.js';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    AuditModule,
    ApprovalsModule,
    AuthModule,
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        // Never log credentials or session cookies.
        redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]', 'res.headers["set-cookie"]'],
        genReqId: (req) => (req.headers['x-correlation-id'] as string | undefined) ?? crypto.randomUUID(),
      },
    }),
  ],
  controllers: [HealthController, ApprovalsController, AdminController],
})
export class AppModule {}
