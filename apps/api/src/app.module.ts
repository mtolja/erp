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
import { CatalogModule } from './catalog/catalog.module.js';
import { BankAccountsModule } from './bank-accounts/bank-accounts.module.js';
import { CustomersModule } from './customers/customers.module.js';
import { TaxModule } from './tax/tax.module.js';
import { ContractsModule } from './contracts/contracts.module.js';
import { InvoiceRunsModule } from './invoice-runs/invoice-runs.module.js';
import { NumberingModule } from './numbering/numbering.module.js';
import { DeliveryModule } from './delivery/delivery.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { TemplatesModule } from './documents/templates.module.js';
import { CorrectionsModule } from './corrections/corrections.module.js';
import { ComplianceModule } from './compliance/compliance.module.js';
import { PayablesModule } from './payables/payables.module.js';
import { ReceivablesModule } from './receivables/receivables.module.js';
import { UsageModule } from './usage/usage.module.js';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    AuditModule,
    ApprovalsModule,
    AuthModule,
    CatalogModule,
    BankAccountsModule,
    CustomersModule,
    TaxModule,
    ContractsModule,
    InvoiceRunsModule,
    NumberingModule,
    TemplatesModule,
    CorrectionsModule,
    ReceivablesModule,
    UsageModule,
    PayablesModule,
    ComplianceModule,
    DocumentsModule,
    DeliveryModule,
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        // Never log credentials or session cookies.
        redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]', 'res.headers["set-cookie"]'],
        // One correlation ID per request: taken from a trusted proxy header if well-formed, else new.
        // It is echoed in the response header so a user can quote it, and written on audit events.
        genReqId: (req, res) => {
          const incoming = req.headers['x-correlation-id'];
          const id = typeof incoming === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
          res.setHeader('x-correlation-id', id);
          return id;
        },
      },
    }),
  ],
  controllers: [HealthController, ApprovalsController, AdminController],
})
export class AppModule {}
