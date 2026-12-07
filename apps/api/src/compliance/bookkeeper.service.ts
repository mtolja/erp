import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { firstDay, isPeriod, lastDay } from '@erp/domain';
import { sql } from 'kysely';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { EmailSettingsService } from '../delivery/email/email-settings.service.js';
import { MAIL_TRANSPORT, type MailTransport } from '../delivery/email/mail.transport.js';
import { DocumentsService } from '../documents/documents.service.js';
import { APP_CONFIG, type AppConfig } from '../infra/config/config.js';
import { Database } from '../infra/db/database.js';
import { ctx, userId } from '../infra/db/context.js';
import { zagrebToday } from '../receivables/receivables.service.js';
import { buildBookkeeperPackage, type PackageContents } from './bookkeeper-package.js';

export const BOOKKEEPER_RECIPIENT = 'bookkeeper.recipient';
/** Where the month's invoices go is a finance decision, approved by a second person. */
const RECIPIENT_APPROVERS = ['finance_approver', 'org_owner'];

export interface BookkeeperSettings extends Record<string, unknown> {
  recipientName: string;
  recipientEmail: string;
  linkValidDays: number;
}

export interface PackageView {
  id: string;
  period: string;
  version: number;
  state: 'prepared' | 'sent' | 'superseded';
  fileName: string;
  sizeBytes: number;
  sha256: string;
  contents: PackageContents;
  preparedAt: Date;
  sentAt: Date | null;
  sentTo: string | null;
  linkExpiresAt: Date | null;
  downloads: { at: Date; ip: string | null }[];
}

/**
 * The monthly hand-off to the external bookkeeper (spec §11 phase 1E): prepare the package, look
 * at it, send the bookkeeper a download link that expires. The ZIP is never attached to an email:
 * it holds every foreign invoice of the month, and a link can expire and is logged when used.
 */
@Injectable()
export class BookkeeperService implements OnModuleInit {
  private readonly log = new Logger(BookkeeperService.name);

  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
    private readonly emailSettings: EmailSettingsService,
    private readonly database: Database,
    @Inject(MAIL_TRANSPORT) private readonly mail: MailTransport,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.approvals.register<BookkeeperSettings>(BOOKKEEPER_RECIPIENT, {
      approverRoles: RECIPIENT_APPROVERS,
      apply: async (p, req) => {
        const c = ctx();
        const values = { recipient_name: p.recipientName, recipient_email: p.recipientEmail, link_valid_days: p.linkValidDays, approval_id: req.id, updated_at: new Date() };
        await c.trx.insertInto('bookkeeper_settings').values({ tenant_id: c.tenantId, ...values }).onConflict((oc) => oc.column('tenant_id').doUpdateSet(values)).execute();
        await this.audit.record({ action: 'bookkeeper.recipient_changed', entityType: 'bookkeeper_settings', entityId: null, after: p, metadata: { approvalId: req.id } });
      },
    });
  }

  // ------------------------------------------------------------------ settings

  async settings(): Promise<BookkeeperSettings | null> {
    const r = await ctx().trx.selectFrom('bookkeeper_settings').selectAll().executeTakeFirst();
    return r ? { recipientName: r.recipient_name, recipientEmail: r.recipient_email, linkValidDays: r.link_valid_days } : null;
  }

  async requestSettingsChange(input: BookkeeperSettings & { reason: string }): Promise<ApprovalRequestView> {
    const { reason, ...payload } = input;
    return this.approvals.request({ kind: BOOKKEEPER_RECIPIENT, entityType: 'bookkeeper_settings', entityId: null, payload, currentValue: await this.settings(), reason });
  }

  // ------------------------------------------------------------------ packages

  async list(period?: string): Promise<PackageView[]> {
    let q = ctx().trx.selectFrom('bookkeeper_package').select(['id']).orderBy('period', 'desc').orderBy('version', 'desc').limit(60);
    if (period) q = q.where('period', '=', firstDay(assertPeriod(period)));
    const rows = await q.execute();
    return Promise.all(rows.map((r) => this.get(r.id)));
  }

  async get(id: string): Promise<PackageView> {
    const { trx } = ctx();
    const p = await trx.selectFrom('bookkeeper_package').select(['id', 'period', 'version', 'state', 'file_name', 'sha256', 'contents', 'prepared_at', 'sent_at', 'sent_to', 'token_expires_at', (eb) => eb.fn('octet_length', ['bytes']).as('size')]).where('id', '=', id).executeTakeFirst();
    if (!p) throw new NotFoundError('Bookkeeper package', id);
    const downloads = await trx.selectFrom('bookkeeper_download').select(['at', 'ip']).where('package_id', '=', id).orderBy('at', 'desc').limit(20).execute();
    return { id: p.id, period: p.period.slice(0, 7), version: p.version, state: p.state, fileName: p.file_name, sizeBytes: Number(p.size), sha256: p.sha256, contents: p.contents as PackageContents, preparedAt: p.prepared_at, sentAt: p.sent_at, sentTo: p.sent_to, linkExpiresAt: p.token_expires_at, downloads };
  }

  /** Builds the package for a month that has ended. An unsent earlier version is replaced; a sent one stays. */
  async prepare(period: string): Promise<PackageView> {
    assertPeriod(period);
    if (lastDay(period) >= zagrebToday()) throw new ConflictError(`${period} has not ended yet`, 'period_not_ended');
    const c = ctx();
    // One preparation at a time per tenant, so two clicks cannot create the same version twice.
    await sql`SELECT pg_advisory_xact_lock(hashtext(${'bookkeeper_package:' + c.tenantId}))`.execute(c.trx);
    const built = await buildBookkeeperPackage(period, this.documents);
    const last = await c.trx.selectFrom('bookkeeper_package').select(['version']).where('period', '=', firstDay(period)).orderBy('version', 'desc').executeTakeFirst();
    const version = (last?.version ?? 0) + 1;
    await c.trx.updateTable('bookkeeper_package').set({ state: 'superseded' }).where('period', '=', firstDay(period)).where('state', '=', 'prepared').execute();
    const sha256 = createHash('sha256').update(built.zip).digest('hex');
    const row = await c.trx
      .insertInto('bookkeeper_package')
      .values({ tenant_id: c.tenantId, period: firstDay(period), version, file_name: `knjigovodja-${period}-v${version}.zip`, sha256, bytes: built.zip, contents: JSON.stringify(built.contents), prepared_by: userId() })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'bookkeeper.package_prepared', entityType: 'bookkeeper_package', entityId: row.id, after: { period, version, sha256, outbound: built.contents.outbound.total, pdfs: built.contents.outbound.pdfs, inboundFiles: built.contents.inbound.files } });
    this.log.log({ msg: 'bookkeeper package prepared', period, version, bytes: built.zip.length });
    return this.get(row.id);
  }

  /** For signed-in users: the ZIP itself. */
  async file(id: string): Promise<{ fileName: string; bytes: Buffer }> {
    const p = await ctx().trx.selectFrom('bookkeeper_package').select(['file_name', 'bytes']).where('id', '=', id).executeTakeFirst();
    if (!p) throw new NotFoundError('Bookkeeper package', id);
    return { fileName: p.file_name, bytes: p.bytes };
  }

  /**
   * Emails the bookkeeper a link to the package. Sending again (e.g. after the link expired) makes
   * a new link; the old one stops working.
   */
  async send(id: string): Promise<PackageView> {
    const c = ctx();
    const p = await c.trx.selectFrom('bookkeeper_package').select(['id', 'period', 'version', 'state', 'file_name']).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!p) throw new NotFoundError('Bookkeeper package', id);
    if (p.state === 'superseded') throw new ConflictError('A newer version of this package exists; send that one', 'superseded');
    const settings = await this.settings();
    if (!settings) throw new ConflictError('Set the bookkeeper\'s email address first (it needs approval)', 'no_recipient');
    const sender = await this.emailSettings.settings();
    if (!sender) throw new ConflictError('Set up the email sender under Settings → Email first', 'email_not_configured');

    const token = randomBytes(32).toString('base64url');
    const expires = new Date(Date.now() + settings.linkValidDays * 86_400_000);
    const link = `${this.config.APP_BASE_URL.replace(/\/$/, '')}/api/bookkeeper/download/${token}`;
    const month = `${p.period.slice(5, 7)}/${p.period.slice(0, 4)}`;
    await c.trx.updateTable('bookkeeper_package').set({ state: 'sent', sent_by: userId(), sent_at: new Date(), sent_to: settings.recipientEmail, token_sha256: sha256(token), token_expires_at: expires }).where('id', '=', id).execute();
    // Sent inside the transaction: if the mail server refuses, nothing is marked sent.
    await this.mail.send({
      from: { name: sender.fromName, address: sender.fromAddress },
      replyTo: sender.replyTo,
      to: [settings.recipientEmail],
      bcc: null,
      subject: `Paket za knjigovođu ${month} / Bookkeeper package ${month}`,
      text: [
        `Poštovani/a ${settings.recipientName},`,
        '',
        `paket dokumenata za ${month} (verzija ${p.version}) možete preuzeti ovdje:`,
        link,
        '',
        `Poveznica vrijedi do ${expires.toISOString().slice(0, 10)}. Hrvatske e-račune i dalje preuzimate u MER-u.`,
        '',
        '---',
        `The document package for ${month} (version ${p.version}) can be downloaded at the link above until ${expires.toISOString().slice(0, 10)}.`,
      ].join('\n'),
      messageId: `<bookkeeper-${randomUUID()}@${sender.fromAddress.split('@')[1]}>`,
      envelopeFrom: null,
    });
    await this.audit.record({ action: 'bookkeeper.package_sent', entityType: 'bookkeeper_package', entityId: id, after: { to: settings.recipientEmail, expires } });
    this.log.log({ msg: 'bookkeeper package link sent', packageId: id, period: p.period, mailMode: this.mail.mode });
    return this.get(id);
  }

  /**
   * The bookkeeper's download through the emailed link. No sign-in: the link's secret is the
   * credential, so a wrong, replaced or expired link gets the same answer.
   */
  async downloadByToken(token: string, client: { ip: string | null; userAgent: string | null }): Promise<{ fileName: string; bytes: Buffer }> {
    const tenantId = this.config.TENANT_ID;
    if (!tenantId) throw new Error('TENANT_ID is not configured');
    const gone = new AppError('link_invalid', 'This download link is not valid or has expired. Ask for a new one.', 404);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw gone;
    return this.database.withTenant(tenantId, { type: 'system', id: null }, async ({ trx, tenantId: tid }) => {
      const p = await trx.selectFrom('bookkeeper_package').select(['id', 'file_name', 'bytes', 'token_expires_at', 'state']).where('token_sha256', '=', sha256(token)).executeTakeFirst();
      if (!p || p.state !== 'sent' || !p.token_expires_at || p.token_expires_at < new Date()) {
        this.log.warn({ msg: 'bookkeeper download refused', reason: p ? 'expired' : 'unknown_link', ip: client.ip });
        throw gone;
      }
      await trx.insertInto('bookkeeper_download').values({ tenant_id: tid, package_id: p.id, ip: client.ip, user_agent: client.userAgent?.slice(0, 300) ?? null }).execute();
      this.log.log({ msg: 'bookkeeper package downloaded', packageId: p.id, ip: client.ip });
      return { fileName: p.file_name, bytes: p.bytes };
    });
  }
}

function sha256(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function assertPeriod(p: string): string {
  if (!isPeriod(p)) throw new ValidationError(`Not a month: ${p} (use yyyy-mm)`, undefined, 'bad_period');
  return p;
}
