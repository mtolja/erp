import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { checkSupplierInvoice, normalizeIban, rejectionReportDue, type InvoiceCheck } from '@erp/domain';
import { createHash } from 'node:crypto';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../common/errors.js';
import { OutboxService } from '../delivery/outbox/outbox.service.js';
import { ctx, userId } from '../infra/db/context.js';
import type { SupplierInvoiceTable } from '../infra/db/schema.js';
import type { Selectable } from 'kysely';
import { DOCUMENT_TYPES, MAX_DOCUMENT_BYTES } from './document-limits.js';
import { SuppliersService } from './suppliers.service.js';
import { readUbl, UblReadError } from './ubl-reader.js';

export const SUPPLIER_INVOICE_APPROVE = 'supplier_invoice.approve';
/** Spec §4.5.2: a second person approves; the person who entered an invoice never does. */
const APPROVERS = ['finance_approver', 'org_owner'];

type Row = Selectable<SupplierInvoiceTable>;
type ApprovePayload = { supplierInvoiceId: string; number: string; supplier: string; total: string; currency: string };

/** Fields people enter or correct. For MER invoices only the coding fields are editable: the rest comes from the e-invoice. */
export interface SupplierInvoiceInput {
  supplierId?: string | null;
  number?: string | null;
  issueDate?: string | null;
  dueDate?: string | null;
  deliveryPeriod?: string | null;
  currency?: string | null;
  netTotal?: string | null;
  vatTotal?: string | null;
  total?: string | null;
  iban?: string | null;
  paymentReference?: string | null;
  poReference?: string | null;
  taxTreatment?: Row['tax_treatment'];
  costCenter?: string | null;
  description?: string | null;
}
const CODING_FIELDS = ['supplierId', 'taxTreatment', 'costCenter', 'description', 'poReference'] as const;

export interface SupplierInvoiceView {
  id: string;
  source: string;
  supplierId: string | null;
  supplierName: string | null;
  senderName: string | null;
  senderTaxId: string | null;
  merElectronicId: string | null;
  merStatus: string | null;
  documentType: string;
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  deliveryPeriod: string | null;
  currency: string | null;
  netTotal: string | null;
  vatTotal: string | null;
  total: string | null;
  taxBreakdown: unknown[];
  lines: unknown[];
  iban: string | null;
  paymentReference: string | null;
  poReference: string | null;
  taxTreatment: string | null;
  costCenter: string | null;
  description: string | null;
  state: string;
  checks: InvoiceCheck[];
  onHold: boolean;
  holdReleaseNote: string | null;
  enteredBy: string | null;
  receivedAt: Date;
  approvalId: string | null;
  approvedAt: Date | null;
  rejectedAt: Date | null;
  rejectionReason: string | null;
  rejectionReasonType: string | null;
  rejectionReport: string | null;
  rejectionReportDue: string | null;
  rejectionReportError: string | null;
  paidOn: string | null;
  paidReference: string | null;
  documents: { id: string; fileName: string; mediaType: string; sizeBytes: number; createdAt: Date }[];
}

/**
 * Received supplier invoices (spec §4.5.2, phase 1C): capture, checks, hold, approval by a second
 * person, rejection (reported through MER for Croatian e-invoices) and manual payment marking.
 * No procurement matching in Phase 1: purchases above EUR 10,000 get a PO check in Phase 4.
 */
@Injectable()
export class SupplierInvoicesService implements OnModuleInit {
  private readonly log = new Logger(SupplierInvoicesService.name);

  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly suppliers: SuppliersService,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit(): void {
    this.suppliers.onBankDetailsChanged = (supplierId) => this.recheckOpenOf(supplierId);
    this.approvals.register<ApprovePayload>(SUPPLIER_INVOICE_APPROVE, {
      approverRoles: APPROVERS,
      apply: async (p, req) => {
        const inv = await this.row(p.supplierInvoiceId, true);
        if (inv.state !== 'in_approval') throw new ConflictError(`The invoice is ${inv.state}`, 'not_in_approval');
        if (inv.entered_by && inv.entered_by === userId()) throw new ForbiddenError('You entered this invoice, so someone else must approve it', 'own_entry');
        // The data could not change while in approval (trigger), but bank details could have.
        const checks = await this.computeChecks(inv);
        if (checks.some((c) => c.severity === 'block') || this.unreleasedHold(inv, checks)) throw new ConflictError('The invoice no longer passes its checks; it goes back to review', 'checks_failed');
        await ctx().trx.updateTable('supplier_invoice').set({ state: 'approved', approved_at: new Date(), checks: JSON.stringify(checks) }).where('id', '=', inv.id).execute();
        await this.audit.record({ action: 'supplier_invoice.approved', entityType: 'supplier_invoice', entityId: inv.id, after: p, metadata: { approvalId: req.id } });
      },
      onClosed: async (p) => {
        await ctx().trx.updateTable('supplier_invoice').set({ state: 'received', approval_id: null }).where('id', '=', p.supplierInvoiceId).where('state', '=', 'in_approval').execute();
      },
    });
  }

  // ------------------------------------------------------------------ reading

  async list(filter: { state?: string | undefined; supplierId?: string | undefined }): Promise<SupplierInvoiceView[]> {
    let q = ctx().trx.selectFrom('supplier_invoice').select('id').orderBy('received_at', 'desc').limit(500);
    if (filter.state) q = q.where('state', '=', filter.state as Row['state']);
    if (filter.supplierId) q = q.where('supplier_id', '=', filter.supplierId);
    const ids = await q.execute();
    return Promise.all(ids.map((r) => this.get(r.id)));
  }

  async get(id: string): Promise<SupplierInvoiceView> {
    const { trx } = ctx();
    const r = await this.row(id);
    const supplier = r.supplier_id ? await trx.selectFrom('supplier').select('name').where('id', '=', r.supplier_id).executeTakeFirst() : undefined;
    const docs = await trx.selectFrom('supplier_document').select(['id', 'file_name', 'media_type', 'created_at', (e) => e.fn<number>('octet_length', ['bytes']).as('size')]).where('supplier_invoice_id', '=', id).orderBy('created_at').execute();
    return {
      id: r.id,
      source: r.source,
      supplierId: r.supplier_id,
      supplierName: supplier?.name ?? null,
      senderName: r.sender_name,
      senderTaxId: r.sender_tax_id,
      merElectronicId: r.mer_electronic_id,
      merStatus: r.mer_status_name,
      documentType: r.document_type,
      number: r.number,
      issueDate: r.issue_date,
      dueDate: r.due_date,
      deliveryPeriod: r.delivery_period,
      currency: r.currency,
      netTotal: r.net_total,
      vatTotal: r.vat_total,
      total: r.total,
      taxBreakdown: r.tax_breakdown,
      lines: r.lines,
      iban: r.iban,
      paymentReference: r.payment_reference,
      poReference: r.po_reference,
      taxTreatment: r.tax_treatment,
      costCenter: r.cost_center,
      description: r.description,
      state: r.state,
      checks: r.checks as InvoiceCheck[],
      onHold: this.unreleasedHold(r, r.checks as InvoiceCheck[]),
      holdReleaseNote: r.hold_release_note,
      enteredBy: r.entered_by,
      receivedAt: r.received_at,
      approvalId: r.approval_id,
      approvedAt: r.approved_at,
      rejectedAt: r.rejected_at,
      rejectionReason: r.rejection_reason,
      rejectionReasonType: r.rejection_reason_type,
      rejectionReport: r.rejection_report,
      rejectionReportDue: r.rejection_report_due,
      rejectionReportError: r.rejection_report_error,
      paidOn: r.paid_on,
      paidReference: r.paid_reference,
      documents: docs.map((d) => ({ id: d.id, fileName: d.file_name, mediaType: d.media_type, sizeBytes: Number(d.size), createdAt: d.created_at })),
    };
  }

  async document(invoiceId: string, documentId: string): Promise<{ fileName: string; mediaType: string; bytes: Buffer }> {
    const d = await ctx().trx.selectFrom('supplier_document').select(['file_name', 'media_type', 'bytes']).where('id', '=', documentId).where('supplier_invoice_id', '=', invoiceId).executeTakeFirst();
    if (!d) throw new NotFoundError('Document', documentId);
    return { fileName: d.file_name, mediaType: d.media_type, bytes: d.bytes };
  }

  // ------------------------------------------------------------------ capture

  /** A supplier invoice that did not come through MER, entered by designated staff (spec §4.5.2 v2). */
  async createManual(input: SupplierInvoiceInput, source: 'upload' | 'email' = 'upload'): Promise<SupplierInvoiceView> {
    const c = ctx();
    const row = await c.trx
      .insertInto('supplier_invoice')
      .values({ tenant_id: c.tenantId, source, state: 'draft', entered_by: userId(), ...(await this.columns(input, null)) })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record({ action: 'supplier_invoice.entered', entityType: 'supplier_invoice', entityId: row.id, after: input });
    await this.recheck(row.id);
    return this.get(row.id);
  }

  async update(id: string, input: SupplierInvoiceInput): Promise<SupplierInvoiceView> {
    const inv = await this.row(id, true);
    if (inv.state !== 'draft' && inv.state !== 'received') throw new ConflictError(`An invoice that is ${inv.state.replace('_', ' ')} cannot be edited`, 'not_editable');
    if (inv.source === 'mer') {
      const other = Object.keys(input).filter((k) => !(CODING_FIELDS as readonly string[]).includes(k) && input[k as keyof SupplierInvoiceInput] !== undefined);
      if (other.length) throw new ValidationError(`An e-invoice's own data comes from MER and cannot be edited (${other.join(', ')}); reject it if it is wrong`, undefined, 'mer_data_locked');
    }
    const before = await this.get(id);
    await ctx().trx.updateTable('supplier_invoice').set(await this.columns(input, inv)).where('id', '=', id).execute();
    await this.audit.record({ action: 'supplier_invoice.updated', entityType: 'supplier_invoice', entityId: id, before: { ...before, documents: undefined, checks: undefined }, after: input });
    await this.recheck(id);
    return this.get(id);
  }

  /**
   * Keeps an uploaded file with the invoice, unchanged. A UBL XML on a draft fills in the
   * empty fields from the document, so a foreign e-invoice need not be typed in.
   */
  async addDocument(id: string, file: { fileName: string; mediaType: string; bytes: Buffer }): Promise<SupplierInvoiceView> {
    const inv = await this.row(id, true);
    if (!DOCUMENT_TYPES.includes(file.mediaType)) throw new ValidationError(`Files of type ${file.mediaType} are not accepted; use PDF, PNG, JPEG or XML`, undefined, 'unsupported_type');
    if (file.bytes.length === 0 || file.bytes.length > MAX_DOCUMENT_BYTES) throw new ValidationError('The file is empty or larger than 10 MB', undefined, 'file_size');
    if (inv.source === 'mer') throw new ConflictError('An e-invoice keeps the document MER delivered; nothing can be added', 'mer_document');
    await this.storeDocument(id, file);
    if (file.mediaType.includes('xml') && inv.state === 'draft') {
      try {
        const u = readUbl(file.bytes.toString('utf8'));
        const fill: SupplierInvoiceInput = {};
        const take = <K extends keyof SupplierInvoiceInput>(k: K, v: SupplierInvoiceInput[K]) => {
          if (v && !inv[toColumn(k)]) fill[k] = v;
        };
        take('number', u.number);
        take('issueDate', u.issueDate);
        take('dueDate', u.dueDate);
        take('currency', u.currency);
        take('netTotal', u.netTotal);
        take('vatTotal', u.vatTotal);
        take('total', u.total);
        take('iban', u.iban);
        take('paymentReference', u.paymentReference);
        take('poReference', u.poReference);
        take('deliveryPeriod', u.deliveryPeriod);
        if (!inv.supplier_id) {
          const s = await this.suppliers.findByTaxId(u.supplier.oib, u.supplier.vatId);
          if (s) fill.supplierId = s.id;
        }
        await ctx().trx.updateTable('supplier_invoice').set({ ...(await this.columns(fill, inv)), lines: JSON.stringify(u.lines), tax_breakdown: JSON.stringify(u.breakdown), sender_name: u.supplier.name, sender_tax_id: u.supplier.vatId ?? u.supplier.oib }).where('id', '=', id).execute();
      } catch (e) {
        if (!(e instanceof UblReadError)) throw e;
        this.log.warn({ msg: 'uploaded XML could not be read as UBL', supplierInvoiceId: id, error: e.message });
      }
    }
    await this.audit.record({ action: 'supplier_invoice.document_added', entityType: 'supplier_invoice', entityId: id, after: { fileName: file.fileName, mediaType: file.mediaType, bytes: file.bytes.length } });
    await this.recheck(id);
    return this.get(id);
  }

  /** Used by the MER inbox: stores what MER delivered and the invoice read from it. */
  async storeDocument(invoiceId: string, file: { fileName: string; mediaType: string; bytes: Buffer }): Promise<void> {
    const c = ctx();
    await c.trx
      .insertInto('supplier_document')
      .values({ tenant_id: c.tenantId, supplier_invoice_id: invoiceId, file_name: file.fileName, media_type: file.mediaType, sha256: createHash('sha256').update(file.bytes).digest('hex'), bytes: file.bytes, created_by: userId() })
      .execute();
  }

  // ------------------------------------------------------------------ workflow

  /** Sends a complete invoice to a second person. Blocking checks must pass and holds must be released. */
  async submit(id: string, reason: string): Promise<ApprovalRequestView> {
    const inv = await this.row(id, true);
    if (inv.state !== 'draft' && inv.state !== 'received') throw new ConflictError(`The invoice is ${inv.state.replace('_', ' ')}`, 'not_submittable');
    const checks = await this.recheck(id);
    const blocking = checks.filter((c) => c.severity === 'block');
    if (blocking.length) throw new ValidationError('Fix these first: ' + blocking.map((c) => c.message).join('; '), blocking, 'checks_failed');
    const fresh = await this.row(id);
    if (this.unreleasedHold(fresh, checks)) throw new ConflictError('The invoice is on hold: ' + checks.filter((c) => c.severity === 'hold').map((c) => c.message).join('; '), 'on_hold');
    const supplier = await this.suppliers.row(inv.supplier_id!);
    const request = await this.approvals.request({
      kind: SUPPLIER_INVOICE_APPROVE,
      entityType: 'supplier_invoice',
      entityId: id,
      payload: { supplierInvoiceId: id, number: inv.number!, supplier: supplier.name, total: inv.total!, currency: inv.currency! },
      currentValue: null,
      reason,
    });
    await ctx().trx.updateTable('supplier_invoice').set({ state: 'in_approval', approval_id: request.id }).where('id', '=', id).execute();
    return request;
  }

  /**
   * Releases a hold (possible duplicate, unverified IBAN) after someone checked it, e.g. called
   * the supplier on a known number. Never by the person who entered the invoice.
   */
  async releaseHold(id: string, note: string): Promise<SupplierInvoiceView> {
    const inv = await this.row(id, true);
    const checks = await this.recheck(id);
    if (!checks.some((c) => c.severity === 'hold')) throw new ConflictError('The invoice is not on hold', 'not_on_hold');
    if (inv.entered_by && inv.entered_by === userId()) throw new ForbiddenError('You entered this invoice, so someone else must release its hold', 'own_entry');
    await ctx()
      .trx.updateTable('supplier_invoice')
      .set({ hold_reason: holdKey(checks), hold_released_by: userId(), hold_released_at: new Date(), hold_release_note: note })
      .where('id', '=', id)
      .execute();
    await this.audit.record({ action: 'supplier_invoice.hold_released', entityType: 'supplier_invoice', entityId: id, after: { holds: checks.filter((c) => c.severity === 'hold').map((c) => c.code), note } });
    return this.get(id);
  }

  /**
   * Rejects an invoice. A Croatian e-invoice's rejection is reported to the Tax Administration
   * through MER, by the 20th of the following month (gap review C3, verified).
   */
  async reject(id: string, input: { reasonType: 'N' | 'U' | 'O'; reason: string }): Promise<SupplierInvoiceView> {
    const inv = await this.row(id, true);
    if (inv.state !== 'draft' && inv.state !== 'received') throw new ConflictError(`An invoice that is ${inv.state.replace('_', ' ')} cannot be rejected`, 'not_rejectable');
    const viaMer = inv.source === 'mer';
    const receivedOn = inv.received_at.toISOString().slice(0, 10);
    await ctx()
      .trx.updateTable('supplier_invoice')
      .set({
        state: 'rejected',
        rejected_at: new Date(),
        rejected_by: userId(),
        rejection_reason: input.reason,
        rejection_reason_type: input.reasonType,
        rejection_report: viaMer ? 'queued' : 'not_needed',
        rejection_report_due: viaMer ? rejectionReportDue(receivedOn) : null,
      })
      .where('id', '=', id)
      .execute();
    if (viaMer) await this.outbox.enqueue('mer.reject', { type: 'supplier_invoice', id }, {});
    await this.audit.record({ action: 'supplier_invoice.rejected', entityType: 'supplier_invoice', entityId: id, after: input, metadata: { reportedToMer: viaMer } });
    return this.get(id);
  }

  /** Payments are made in the bank by hand until Phase 3; treasury records them here. */
  async markPaid(id: string, input: { paidOn: string; reference: string | null }): Promise<SupplierInvoiceView> {
    const inv = await this.row(id, true);
    if (inv.state !== 'approved') throw new ConflictError('Only an approved invoice can be marked paid', 'not_approved');
    await ctx().trx.updateTable('supplier_invoice').set({ state: 'paid', paid_on: input.paidOn, paid_reference: input.reference, paid_by: userId() }).where('id', '=', id).execute();
    await this.audit.record({ action: 'supplier_invoice.paid', entityType: 'supplier_invoice', entityId: id, after: input });
    return this.get(id);
  }

  // ------------------------------------------------------------------ checks

  /** Runs the checks again and stores them (and drops a released hold whose reason changed). */
  async recheck(id: string): Promise<InvoiceCheck[]> {
    const inv = await this.row(id);
    const checks = await this.computeChecks(inv);
    const holds = holdKey(checks);
    const releaseStale = inv.hold_reason !== null && inv.hold_reason !== holds;
    await ctx()
      .trx.updateTable('supplier_invoice')
      .set({ checks: JSON.stringify(checks), ...(releaseStale ? { hold_reason: null, hold_released_by: null, hold_released_at: null, hold_release_note: null } : {}) })
      .where('id', '=', id)
      .execute();
    return checks;
  }

  private async recheckOpenOf(supplierId: string): Promise<void> {
    const open = await ctx().trx.selectFrom('supplier_invoice').select('id').where('supplier_id', '=', supplierId).where('state', 'in', ['draft', 'received']).execute();
    for (const o of open) await this.recheck(o.id);
  }

  private async computeChecks(inv: Row): Promise<InvoiceCheck[]> {
    const supplier = inv.supplier_id ? await this.suppliers.row(inv.supplier_id) : null;
    const checks = checkSupplierInvoice({
      supplierKnown: Boolean(supplier),
      supplierCountry: supplier?.country ?? null,
      supplierOib: supplier?.oib ?? null,
      number: inv.number,
      issueDate: inv.issue_date,
      dueDate: inv.due_date,
      currency: inv.currency,
      netTotal: inv.net_total,
      vatTotal: inv.vat_total,
      total: inv.total,
      breakdown: inv.tax_breakdown as { taxableAmount: string; taxAmount: string }[],
      lineNets: (inv.lines as { netAmount: string }[]).map((l) => l.netAmount),
      iban: inv.iban,
      approvedIbans: supplier ? await this.suppliers.approvedIbans(supplier.id) : [],
      taxTreatment: inv.tax_treatment,
      costCenter: inv.cost_center,
    });
    if (inv.source !== 'mer' && inv.state === 'draft') {
      const docs = await ctx().trx.selectFrom('supplier_document').select('id').where('supplier_invoice_id', '=', inv.id).executeTakeFirst();
      if (!docs) checks.push({ code: 'no_document', severity: 'block', message: 'Attach the invoice document (PDF, image or XML)' });
    }
    if (supplier?.status === 'blocked') checks.push({ code: 'supplier_blocked', severity: 'block', message: `${supplier.name} is blocked` });
    const dup = await this.possibleDuplicate(inv);
    if (dup) checks.push({ code: 'possible_duplicate', severity: 'hold', message: `Possible duplicate of ${dup.number ?? 'an invoice'} received ${dup.received_at.toISOString().slice(0, 10)} (same supplier and ${dup.why})` });
    return checks;
  }

  /** Spec §4.5.2: same supplier and number, or same supplier, date, currency and total. */
  private async possibleDuplicate(inv: Row): Promise<{ number: string | null; received_at: Date; why: string } | undefined> {
    if (!inv.supplier_id) return undefined;
    const others = await ctx()
      .trx.selectFrom('supplier_invoice')
      .select(['number', 'received_at', 'issue_date', 'currency', 'total'])
      .where('supplier_id', '=', inv.supplier_id)
      .where('id', '!=', inv.id)
      .where('state', '!=', 'rejected')
      .execute();
    const norm = (n: string | null) => (n ?? '').replace(/\s+/g, '').toUpperCase();
    for (const o of others) {
      if (inv.number && norm(o.number) === norm(inv.number)) return { ...o, why: 'invoice number' };
      if (inv.issue_date && inv.total && o.issue_date === inv.issue_date && o.currency === inv.currency && o.total === inv.total) return { ...o, why: 'date and amount' };
    }
    return undefined;
  }

  private unreleasedHold(inv: Row, checks: InvoiceCheck[]): boolean {
    const holds = holdKey(checks);
    return holds !== '' && inv.hold_reason !== holds;
  }

  // ------------------------------------------------------------------ helpers

  async row(id: string, lock = false): Promise<Row> {
    let q = ctx().trx.selectFrom('supplier_invoice').selectAll().where('id', '=', id);
    if (lock) q = q.forUpdate();
    const r = await q.executeTakeFirst();
    if (!r) throw new NotFoundError('Supplier invoice', id);
    return r;
  }

  private async columns(i: SupplierInvoiceInput, current: Row | null) {
    const out: Partial<Record<keyof Row, unknown>> = {};
    if (i.supplierId !== undefined) {
      if (i.supplierId) await this.suppliers.row(i.supplierId);
      out.supplier_id = i.supplierId;
      // A new supplier brings its default cost centre if none is set yet.
      if (i.supplierId && !(i.costCenter ?? current?.cost_center)) out.cost_center = (await this.suppliers.row(i.supplierId)).default_cost_center;
    }
    for (const k of ['number', 'issueDate', 'dueDate', 'deliveryPeriod', 'currency', 'netTotal', 'vatTotal', 'total', 'paymentReference', 'poReference', 'taxTreatment', 'costCenter', 'description'] as const) {
      if (i[k] !== undefined) out[toColumn(k)] = i[k] === '' ? null : i[k];
    }
    if (i.iban !== undefined) out.iban = i.iban ? normalizeIban(i.iban) : null;
    return out as Partial<Pick<Row, 'supplier_id' | 'number' | 'issue_date' | 'due_date' | 'delivery_period' | 'currency' | 'net_total' | 'vat_total' | 'total' | 'iban' | 'payment_reference' | 'po_reference' | 'tax_treatment' | 'cost_center' | 'description'>>;
  }
}

/** The holds of a check run as one string: a release covers exactly these holds. */
function holdKey(checks: InvoiceCheck[]): string {
  return checks
    .filter((c) => c.severity === 'hold')
    .map((c) => `${c.code}:${c.message}`)
    .sort()
    .join('|');
}

const COLUMN: Record<string, keyof Row> = {
  supplierId: 'supplier_id',
  number: 'number',
  issueDate: 'issue_date',
  dueDate: 'due_date',
  deliveryPeriod: 'delivery_period',
  currency: 'currency',
  netTotal: 'net_total',
  vatTotal: 'vat_total',
  total: 'total',
  iban: 'iban',
  paymentReference: 'payment_reference',
  poReference: 'po_reference',
  taxTreatment: 'tax_treatment',
  costCenter: 'cost_center',
  description: 'description',
};
function toColumn(k: keyof SupplierInvoiceInput): keyof Row {
  return COLUMN[k]!;
}
