import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { ApprovalsService, type ApprovalRequestView } from '../../approvals/approvals.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { ValidationError } from '../../common/errors.js';
import { APP_CONFIG, type AppConfig } from '../../infra/config/config.js';
import { ctx } from '../../infra/db/context.js';
import { DEFAULT_EMAIL_TEMPLATES, TEMPLATE_VARIABLES, unknownVariables, type EmailText } from './email-template.js';

export const emailSettingsSchema = z.object({
  fromAddress: z.string().trim().toLowerCase().email(),
  fromName: z.string().trim().min(1).max(100).refine((v) => !/[\r\n<>"]/.test(v), 'No line breaks, quotes or angle brackets'),
  replyTo: z.string().trim().toLowerCase().email().nullable().default(null),
  bcc: z.string().trim().toLowerCase().email().nullable().default(null),
});
export type EmailSettings = z.infer<typeof emailSettingsSchema>;

export const EMAIL_SETTINGS_CHANGE = 'email_settings.change';
/** Who may approve a sender change; never the person who asked (enforced by ApprovalsService). */
const SENDER_APPROVERS = ['billing_admin', 'org_owner'];

export const emailTemplateSchema = z.object({
  language: z.enum(['hr', 'en']),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10_000),
});

export interface EmailTemplateView extends EmailText {
  language: string;
  /** null = the built-in default; nothing saved yet. */
  version: number | null;
}

/**
 * Who invoice emails come from and what they say (Settings → Email). Both are append-only: each
 * change is a new row, and every sent email records the template version it used.
 * The sender changes only through maker-checker approval (spec §3 v2); templates are wording,
 * versioned and audited, and change directly.
 * SMTP host and password are not here: they live in the server environment (Ansible vault).
 */
@Injectable()
export class EmailSettingsService implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.approvals.register<EmailSettings & Record<string, unknown>>(EMAIL_SETTINGS_CHANGE, {
      approverRoles: SENDER_APPROVERS,
      validate: (p) => this.checkDomains(p),
      apply: async (p, req) => {
        this.checkDomains(p); // the allowed domains may have changed while the request waited
        const c = ctx();
        const row = await c.trx
          .insertInto('email_settings')
          .values({ tenant_id: c.tenantId, from_address: p.fromAddress, from_name: p.fromName, reply_to: p.replyTo, bcc: p.bcc, approval_id: req.id, created_by: req.requestedBy })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.audit.record({ action: 'email_settings.changed', entityType: 'email_settings', entityId: row.id, before: req.currentValue, after: p, metadata: { approvalId: req.id } });
      },
    });
  }

  /** The sender in force, or null when nobody has set it up yet (emails then fail with a clear reason). */
  async settings(): Promise<EmailSettings | null> {
    const row = await ctx().trx.selectFrom('email_settings').selectAll().orderBy('created_at', 'desc').orderBy('id', 'desc').executeTakeFirst();
    return row ? { fromAddress: row.from_address, fromName: row.from_name, replyTo: row.reply_to, bcc: row.bcc } : null;
  }

  /** Propose a new sender; it applies when a second person approves it. */
  async requestSettingsChange(input: EmailSettings & { reason: string }): Promise<ApprovalRequestView> {
    const { reason, ...payload } = input;
    return this.approvals.request({ kind: EMAIL_SETTINGS_CHANGE, entityType: 'email_settings', entityId: null, payload, currentValue: await this.settings(), reason });
  }

  /** From and Reply-To must be on a domain whose SPF/DKIM/DMARC we control, or the invoices land in spam. */
  private checkDomains(input: EmailSettings): void {
    for (const [label, address] of [['From', input.fromAddress], ['Reply-To', input.replyTo]] as const) {
      if (address && !this.isAllowedDomain(address)) {
        throw new ValidationError(`${label} address ${address} is not on an allowed sending domain (${this.config.MAIL_ALLOWED_DOMAINS.join(', ')}). Ask IT to add the domain to MAIL_ALLOWED_DOMAINS after setting up SPF, DKIM and DMARC.`, { field: label }, 'mail_domain_not_allowed');
      }
    }
  }

  /** The template for a language; English when that language has none (translation fallback rule, spec v2). */
  async template(language: string): Promise<EmailTemplateView> {
    for (const lang of language === 'en' ? ['en'] : [language, 'en']) {
      const row = await ctx().trx.selectFrom('email_template').selectAll().where('kind', '=', 'invoice').where('language', '=', lang).orderBy('version', 'desc').executeTakeFirst();
      if (row) return { language: lang, version: row.version, subject: row.subject, body: row.body };
      if (lang in DEFAULT_EMAIL_TEMPLATES) return { language: lang, version: null, ...DEFAULT_EMAIL_TEMPLATES[lang as 'hr' | 'en'] };
    }
    return { language: 'en', version: null, ...DEFAULT_EMAIL_TEMPLATES.en };
  }

  async templates(): Promise<{ templates: EmailTemplateView[]; variables: typeof TEMPLATE_VARIABLES }> {
    return { templates: [await this.template('hr'), await this.template('en')], variables: TEMPLATE_VARIABLES };
  }

  async saveTemplate(input: z.infer<typeof emailTemplateSchema>): Promise<EmailTemplateView> {
    const unknown = [...new Set([...unknownVariables(input.subject), ...unknownVariables(input.body)])];
    if (unknown.length) {
      throw new ValidationError(`Unknown placeholder ${unknown.map((u) => `{{${u}}}`).join(', ')}. Allowed: ${Object.keys(TEMPLATE_VARIABLES).map((v) => `{{${v}}}`).join(', ')}`, { unknown }, 'unknown_template_variable');
    }
    const c = ctx();
    const before = await this.template(input.language);
    const version = (before.language === input.language ? (before.version ?? 0) : 0) + 1;
    const row = await c.trx
      .insertInto('email_template')
      .values({ tenant_id: c.tenantId, kind: 'invoice', language: input.language, version, subject: input.subject, body: input.body, created_by: c.actor.type === 'user' ? c.actor.id : null })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'email_template.changed', entityType: 'email_template', entityId: row.id, before: { version: before.version, subject: before.subject }, after: { language: input.language, version, subject: input.subject } });
    return { language: input.language, version, subject: input.subject, body: input.body };
  }

  isAllowedDomain(address: string): boolean {
    const domain = address.split('@')[1]?.toLowerCase();
    return !!domain && this.config.MAIL_ALLOWED_DOMAINS.includes(domain);
  }
}
