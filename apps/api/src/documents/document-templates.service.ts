import { createHash } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import type { DocumentLayout, DocumentTemplateTable } from '../infra/db/schema.js';
import type { Selectable } from 'kysely';
import { DEFAULT_TEMPLATE, type TemplateChange, type TemplateSnapshot } from './template-settings.js';

export const DOCUMENT_TEMPLATE_CHANGE = 'document_template.change';

/** The commercial terms are legal wording, so the tax-compliance owner approves (spec §4.5 v2). */
const APPROVERS = ['tax_manager', 'org_owner'];

/** Logos are printed small; anything larger is almost certainly the wrong file. */
export const MAX_LOGO_BYTES = 512 * 1024;

type ChangePayload = TemplateChange & Record<string, unknown>;

/**
 * Phase 1 document templates: one of the fixed layouts plus logo, colour, footer, terms wording
 * and a few optional elements. Versions are append-only; the highest approved version is in force.
 */
@Injectable()
export class DocumentTemplatesService implements OnModuleInit {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<ChangePayload>(DOCUMENT_TEMPLATE_CHANGE, {
      approverRoles: APPROVERS,
      validate: (p) => this.checkLogo(p.logoSha256),
      apply: async (p, req) => {
        await this.checkLogo(p.logoSha256);
        const c = ctx();
        const latest = await c.trx.selectFrom('document_template').select('version').orderBy('version', 'desc').executeTakeFirst();
        const version = (latest?.version ?? 0) + 1;
        await c.trx
          .insertInto('document_template')
          .values({
            tenant_id: c.tenantId,
            version,
            layout: p.layout,
            accent_color: p.accentColor,
            logo_sha256: p.logoSha256,
            footer_hr: p.footer.hr,
            footer_en: p.footer.en,
            terms_prices_hr: p.terms.prices.hr,
            terms_prices_en: p.terms.prices.en,
            terms_wht_hr: p.terms.wht.hr,
            terms_wht_en: p.terms.wht.en,
            show_kpd: p.show.kpd,
            show_contract_po: p.show.contractPo,
            show_terms: p.show.terms,
            approval_id: req.id,
          })
          .execute();
        await this.audit.record({ action: 'document_template.changed', entityType: 'document_template', entityId: null, before: req.currentValue, after: { version, ...p }, metadata: { approvalId: req.id } });
      },
    });
  }

  /** The settings in force now (built-in defaults until a version is approved). */
  async current(): Promise<TemplateSnapshot> {
    const row = await ctx().trx.selectFrom('document_template').selectAll().orderBy('version', 'desc').executeTakeFirst();
    return row ? toSnapshot(row) : DEFAULT_TEMPLATE;
  }

  async history() {
    const rows = await ctx().trx.selectFrom('document_template').selectAll().orderBy('version', 'desc').execute();
    return { current: await this.current(), defaults: DEFAULT_TEMPLATE, versions: rows.map((r) => ({ ...toSnapshot(r), approvalId: r.approval_id, createdAt: r.created_at })) };
  }

  /** What gets frozen into an invoice: the settings in force, with the customer's own layout if set. */
  async resolveFor(customerLayout: DocumentLayout | null): Promise<TemplateSnapshot> {
    const t = await this.current();
    return customerLayout ? { ...t, layout: customerLayout } : t;
  }

  async requestChange(input: TemplateChange & { reason: string }): Promise<ApprovalRequestView> {
    const { reason, ...payload } = input;
    await this.checkLogo(payload.logoSha256);
    const { version: _v, ...current } = await this.current();
    return this.approvals.request({ kind: DOCUMENT_TEMPLATE_CHANGE, entityType: 'document_template', entityId: null, payload, currentValue: { ...current }, reason });
  }

  /** Stores an uploaded logo by its SHA-256; uploading the same file twice is harmless. */
  async uploadAsset(bytes: Buffer, fileName: string): Promise<{ sha256: string; mediaType: string; sizeBytes: number }> {
    if (!bytes.length) throw new ValidationError('The file is empty', undefined, 'asset_empty');
    if (bytes.length > MAX_LOGO_BYTES) throw new ValidationError(`The logo is ${Math.ceil(bytes.length / 1024)} KB; the limit is ${MAX_LOGO_BYTES / 1024} KB`, undefined, 'asset_too_large');
    const mediaType = sniffImage(bytes);
    if (!mediaType) throw new ValidationError('Upload a PNG or JPEG image', undefined, 'asset_type');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const c = ctx();
    const inserted = await c.trx
      .insertInto('document_asset')
      .values({ tenant_id: c.tenantId, sha256, media_type: mediaType, bytes, size_bytes: bytes.length, file_name: fileName.slice(0, 200), uploaded_by: c.actor.type === 'user' ? c.actor.id : null })
      .onConflict((oc) => oc.columns(['tenant_id', 'sha256']).doNothing())
      .returning('sha256')
      .executeTakeFirst();
    if (inserted) await this.audit.record({ action: 'document_asset.uploaded', entityType: 'document_asset', entityId: null, after: { sha256, mediaType, sizeBytes: bytes.length, fileName } });
    return { sha256, mediaType, sizeBytes: bytes.length };
  }

  async asset(sha256: string): Promise<{ mediaType: string; bytes: Buffer }> {
    const row = await ctx().trx.selectFrom('document_asset').select(['media_type', 'bytes']).where('sha256', '=', sha256).executeTakeFirst();
    if (!row) throw new NotFoundError('Document asset', sha256);
    return { mediaType: row.media_type, bytes: row.bytes };
  }

  /** Spec acceptance 33: a billing operator switches a customer between the fixed layouts. */
  async setCustomerLayout(customerId: string, layout: DocumentLayout | null): Promise<{ customerId: string; layout: DocumentLayout | null }> {
    const { trx } = ctx();
    const before = await trx.selectFrom('customer').select('document_layout').where('id', '=', customerId).executeTakeFirst();
    if (!before) throw new NotFoundError('Customer', customerId);
    await trx.updateTable('customer').set({ document_layout: layout }).where('id', '=', customerId).execute();
    // Recorded on the customer, so an open invoice run sees its preview as stale.
    await this.audit.record({ action: 'customer.document_layout_changed', entityType: 'customer', entityId: customerId, before: { layout: before.document_layout }, after: { layout } });
    return { customerId, layout };
  }

  private async checkLogo(sha256: string | null): Promise<void> {
    if (!sha256) return;
    const found = await ctx().trx.selectFrom('document_asset').select('sha256').where('sha256', '=', sha256).executeTakeFirst();
    if (!found) throw new ValidationError('The logo was not found; upload it again', undefined, 'logo_missing');
  }
}

function toSnapshot(r: Selectable<DocumentTemplateTable>): TemplateSnapshot {
  return {
    version: r.version,
    layout: r.layout,
    accentColor: r.accent_color,
    logoSha256: r.logo_sha256,
    footer: { hr: r.footer_hr, en: r.footer_en },
    terms: { prices: { hr: r.terms_prices_hr, en: r.terms_prices_en }, wht: { hr: r.terms_wht_hr, en: r.terms_wht_en } },
    show: { kpd: r.show_kpd, contractPo: r.show_contract_po, terms: r.show_terms },
  };
}

/** Trust the file's first bytes, not its name or the browser's content type. */
function sniffImage(b: Buffer): 'image/png' | 'image/jpeg' | null {
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}
