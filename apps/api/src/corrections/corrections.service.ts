import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { addDays, assertIsoDate, CorrectionError, dec, planCorrection, remainingCorrectable, type CorrectableLine, type CorrectionLine, type CorrectionRequest, type VatCategory } from '@erp/domain';
import type { Selectable } from 'kysely';
import { ApprovalsService, type ApprovalRequestView } from '../approvals/approvals.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { DocumentTemplatesService } from '../documents/document-templates.service.js';
import type { InvoiceDocument } from '../documents/invoice-document.js';
import { ctx } from '../infra/db/context.js';
import type { InvoiceLineTable, InvoiceTable } from '../infra/db/schema.js';
import { NumberingService, type AllocatedNumber } from '../numbering/numbering.service.js';
import { InvoiceSnapshotBuilder } from '../invoice-runs/invoice-snapshot.builder.js';
import { canonicalJson, snapshotHash } from '../invoice-runs/snapshot.js';

export const INVOICE_CORRECTION = 'invoice.correction';

/** Spec §2/§3: finance approves storno and credit notes; never the person who asked. */
const APPROVERS = ['finance_approver', 'org_owner'];

/** What a person asks for. The amounts are recomputed when the approval is applied. */
export type CorrectionPayload =
  | { action: 'storno'; invoiceId: string; scope: 'full' }
  | { action: 'storno'; invoiceId: string; scope: 'partial'; lines: { lineId: string; quantity: string }[] }
  | { action: 'credit_note'; invoiceId: string; lines: { lineId: string; amount: string }[] }
  /** Cancel-and-reissue: a full storno and a new invoice with the same lines, e.g. after a rejection. */
  | { action: 'reissue'; invoiceId: string };

type Invoice = Selectable<InvoiceTable>;
type Line = Selectable<InvoiceLineTable>;
type Approval = { requestedBy: string; approvedBy: string | null; approvalId: string };

/**
 * Corrections of issued invoices (spec §4.4.2): storno (UBL 384/P10), credit note (381/P9) and
 * cancel-and-reissue. Each correction is a new issued document with its own number from the shared
 * sequence, linked to the original line by line; the original is never changed. Every correction
 * goes through maker-checker approval, and the amounts are recomputed at approval so two requests
 * can never reverse the same amount twice.
 */
@Injectable()
export class CorrectionsService implements OnModuleInit {
  private readonly log = new Logger(CorrectionsService.name);

  constructor(
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly snapshots: InvoiceSnapshotBuilder,
    private readonly templates: DocumentTemplatesService,
  ) {}

  onModuleInit(): void {
    this.approvals.register<CorrectionPayload & Record<string, unknown>>(INVOICE_CORRECTION, {
      approverRoles: APPROVERS,
      validate: async (p) => {
        await this.validate(p);
      },
      apply: (p, req) => this.apply(p, { requestedBy: req.requestedBy, approvedBy: actorId(), approvalId: req.id }, req.reason),
    });
  }

  /** Ask for a correction; it is issued when a second person approves it. */
  async request(payload: CorrectionPayload, reason: string): Promise<ApprovalRequestView> {
    const preview = await this.validate(payload);
    return this.approvals.request({ kind: INVOICE_CORRECTION, entityType: 'invoice', entityId: payload.invoiceId, payload: { ...payload, preview }, reason });
  }

  /** Checks the request against today's remaining amounts; returns the totals it would carry. */
  private async validate(p: CorrectionPayload): Promise<{ grandTotal: string; taxTotal: string }> {
    const original = await this.original(p.invoiceId);
    const lines = await this.correctable(original.id);
    if (p.action === 'reissue') {
      if (lines.some((l) => !dec(l.corrected.quantity).isZero() || !dec(l.corrected.taxableAmount).isZero())) throw new ConflictError('This invoice already has corrections; a reissue replaces an untouched invoice only', 'already_corrected');
      await this.checkReissueBuyer(original);
      return { grandTotal: original.grand_total, taxTotal: original.tax_total };
    }
    const plan = this.plan(lines, toRequest(p), original.currency);
    return { grandTotal: plan.totals.grandTotal.toFixed(), taxTotal: plan.totals.taxTotal.toFixed() };
  }

  private async apply(p: CorrectionPayload, approval: Approval, reason: string): Promise<void> {
    const original = await this.original(p.invoiceId, true);
    const lines = await this.correctable(original.id);
    const request: CorrectionRequest = p.action === 'reissue' ? { kind: 'storno', scope: 'full' } : toRequest(p);
    if (p.action === 'reissue') await this.checkReissueBuyer(original);
    const plan = this.plan(lines, request, original.currency);
    const scope = request.kind === 'storno' && request.scope === 'full' ? 'full' : 'partial';
    const correctionId = await this.issueCorrection(original, request.kind, scope, plan.lines, plan.totals, reason, approval);
    let replacementId: string | null = null;
    if (p.action === 'reissue') replacementId = await this.issueReplacement(original, reason, approval);
    await this.audit.record({ action: `invoice.${p.action === 'reissue' ? 'reissued' : 'corrected'}`, entityType: 'invoice', entityId: original.id, after: { correctionId, replacementId, kind: request.kind, scope, grandTotal: plan.totals.grandTotal.toFixed() }, metadata: { approvalId: approval.approvalId, reason } });
  }

  // ---------------------------------------------------------------- issuing

  /** Writes the storno or credit note with its lines, numbers it and freezes its snapshot. */
  private async issueCorrection(original: Invoice, kind: 'storno' | 'credit_note', scope: 'full' | 'partial', planned: CorrectionLine[], totals: ReturnType<typeof planCorrection>['totals'], reason: string, approval: Approval): Promise<string> {
    const { trx, tenantId } = ctx();
    const today = zagrebToday();
    const originalLines = await trx.selectFrom('invoice_line').selectAll().where('invoice_id', '=', original.id).orderBy('position').execute();
    const byId = new Map(originalLines.map((l) => [l.id, l]));
    const discountTotal = planned.reduce((s, c) => s.plus(dec(c.invoiceDiscount)), dec('0'));
    const inv = await trx
      .insertInto('invoice')
      .values({
        tenant_id: tenantId,
        run_id: null,
        group_id: original.group_id, // keeps the split group together for reconciliation (spec §4.4)
        kind: original.kind,
        document_type: kind,
        customer_id: original.customer_id,
        billing_account_id: original.billing_account_id,
        contract_id: original.contract_id,
        currency: original.currency,
        language: original.language,
        invoice_date: today,
        due_date: today,
        service_period_start: original.service_period_start,
        service_period_end: original.service_period_end,
        contract_number: original.contract_number,
        po_number: original.po_number,
        line_net_total: totals.lineNetTotal.toFixed(),
        tax_total: totals.taxTotal.toFixed(),
        grand_total: totals.grandTotal.toFixed(),
        tax_breakdown: JSON.stringify(totals.breakdown.map((b) => ({ category: b.category, rate: b.rate, exemptionCode: b.exemptionCode, taxableAmount: b.taxableAmount.toFixed(), taxAmount: b.taxAmount.toFixed() }))),
        discounts: JSON.stringify(discountTotal.isZero() ? [] : [{ label: discountLabel(original), total: discountTotal.toFixed(2) }]),
        legal_texts: JSON.stringify(original.legal_texts),
        corrects_invoice_id: original.id,
        correction_reason: reason,
        correction_scope: scope,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    let position = 0;
    for (const c of planned) {
      const o = byId.get(c.lineId)!;
      const credit = kind === 'credit_note';
      await trx
        .insertInto('invoice_line')
        .values({
          tenant_id: tenantId,
          invoice_id: inv.id,
          position: ++position,
          source_type: o.source_type,
          contract_line_id: o.contract_line_id,
          one_time_charge_id: o.one_time_charge_id,
          item_id: o.item_id,
          item_code: o.item_code,
          name: o.name,
          note: o.note,
          unit_code: credit ? 'C62' : o.unit_code,
          quantity: c.quantity,
          // A credit note line is "-1 × the credited amount"; a storno line keeps the original price.
          unit_price: credit ? c.netAmount.replace('-', '') : o.unit_price,
          fraction: credit ? '1' : o.fraction,
          // The original line discount is already inside the net amount being reversed.
          gross_amount: c.netAmount,
          line_discount_percent: null,
          line_discount_amount: '0',
          net_amount: c.netAmount,
          invoice_discount: c.invoiceDiscount,
          taxable_amount: c.taxableAmount,
          service_period_start: o.service_period_start,
          service_period_end: o.service_period_end,
          explanation: lineRef(original, o, kind),
          wht_type: o.wht_type,
          vat_category: o.vat_category,
          vat_rate: o.vat_rate,
          exemption_code: o.exemption_code,
          tax_decision: JSON.stringify(o.tax_decision),
          kpd_code: o.kpd_code,
          corrects_line_id: o.id,
        })
        .execute();
    }

    const n = await this.numbering.allocate(today);
    const snapshot = await this.correctionSnapshot(original, inv.id, n, approval, reason, scope);
    await this.markIssued(inv.id, n, snapshot, approval);
    this.log.log({ msg: 'correction issued', kind, scope, invoiceId: inv.id, number: n.number, corrects: original.number });
    await this.audit.record({ action: `invoice.${kind}_issued`, entityType: 'invoice', entityId: inv.id, after: { number: n.number, corrects: original.number, scope, grandTotal: totals.grandTotal.toFixed(), snapshotHash: snapshotHash(snapshot) }, metadata: { approvalId: approval.approvalId, reason } });
    return inv.id;
  }

  /**
   * The correction's snapshot comes from the original's frozen snapshot (same buyer, seller and
   * tax facts as the document being corrected), with this document's own number, date, lines and
   * totals, and a reference to the original (UBL BG-3).
   */
  private async correctionSnapshot(original: Invoice, id: string, n: AllocatedNumber, approval: Approval, reason: string, scope: 'full' | 'partial') {
    const { trx } = ctx();
    const base = original.snapshot as unknown as InvoiceDocument & Record<string, unknown>;
    const inv = await trx.selectFrom('invoice').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    const lines = await trx.selectFrom('invoice_line').selectAll().where('invoice_id', '=', id).orderBy('position').execute();
    const baseLines = new Map((base.lines as (InvoiceDocument['lines'][number] & { lineId?: string })[]).map((l) => [l.position, l]));
    const originalLines = await trx.selectFrom('invoice_line').select(['id', 'position']).where('invoice_id', '=', original.id).execute();
    const positionOf = new Map(originalLines.map((l) => [l.id, l.position]));
    const customer = await trx.selectFrom('customer').select('document_layout').where('id', '=', original.customer_id).executeTakeFirstOrThrow();
    const approver = approval.approvedBy ? await trx.selectFrom('app_user').select('display_name').where('id', '=', approval.approvedBy).executeTakeFirst() : undefined;
    return {
      ...base,
      documentType: inv.document_type,
      number: n.number,
      sequence: { year: n.year, seq: n.seq },
      paymentReference: { model: n.referenceModel, reference: n.reference },
      invoiceDate: inv.invoice_date,
      dueDate: inv.due_date,
      lineNetTotal: inv.line_net_total,
      taxTotal: inv.tax_total,
      grandTotal: inv.grand_total,
      taxBreakdown: inv.tax_breakdown,
      discounts: inv.discounts,
      correctionOf: { number: original.number!, issueDate: original.invoice_date },
      correction: { invoiceId: original.id, number: original.number, reason, scope },
      lines: lines.map((l) => ({
        ...baseLines.get(positionOf.get(l.corrects_line_id!)!),
        position: l.position,
        unitCode: l.unit_code,
        quantity: l.quantity,
        unitPrice: l.unit_price,
        fraction: l.fraction,
        grossAmount: l.gross_amount,
        lineDiscountPercent: null,
        lineDiscountAmount: l.line_discount_amount,
        netAmount: l.net_amount,
        invoiceDiscount: l.invoice_discount,
        taxableAmount: l.taxable_amount,
        explanation: l.explanation,
        correctsPosition: positionOf.get(l.corrects_line_id!),
      })),
      template: await this.templates.resolveFor(customer.document_layout),
      operator: approver ? { oib: (base.seller as { oib: string }).oib, name: approver.display_name } : null,
      approval,
    };
  }

  /** The replacement in cancel-and-reissue: the same lines and tax, today's master data, a new number. */
  private async issueReplacement(original: Invoice, reason: string, approval: Approval): Promise<string> {
    const { trx, tenantId } = ctx();
    const today = zagrebToday();
    const terms = daysBetween(original.invoice_date, original.due_date);
    const { id: _id, created_at: _c, seq: _s, number_year: _y, number: _n, payment_reference_model: _m, payment_reference: _r, snapshot: _snap, snapshot_hash: _h, issued_at: _ia, issued_by: _ib, status: _st, run_id: _run, ...copy } = original;
    const inv = await trx
      .insertInto('invoice')
      .values({
        ...copy,
        tenant_id: tenantId,
        run_id: null,
        invoice_date: today,
        due_date: addDays(assertIsoDate(today), terms),
        tax_breakdown: JSON.stringify(original.tax_breakdown),
        discounts: JSON.stringify(original.discounts),
        legal_texts: JSON.stringify(original.legal_texts),
        problems: '[]',
        replaces_invoice_id: original.id,
        correction_reason: reason,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const lines = await trx.selectFrom('invoice_line').selectAll().where('invoice_id', '=', original.id).orderBy('position').execute();
    for (const { id: _lid, invoice_id: _iid, tax_decision, ...l } of lines) {
      await trx.insertInto('invoice_line').values({ ...l, invoice_id: inv.id, tax_decision: JSON.stringify(tax_decision) }).execute();
    }
    const n = await this.numbering.allocate(today);
    const snapshot = { ...(await this.snapshots.build(inv.id, n, approval)), replaces: { invoiceId: original.id, number: original.number, reason } };
    await this.markIssued(inv.id, n, snapshot, approval);
    this.log.log({ msg: 'replacement invoice issued', invoiceId: inv.id, number: n.number, replaces: original.number });
    await this.audit.record({ action: 'invoice.issued', entityType: 'invoice', entityId: inv.id, after: { number: n.number, replaces: original.number, snapshotHash: snapshotHash(snapshot) }, metadata: { approvalId: approval.approvalId, reason } });
    return inv.id;
  }

  private async markIssued(id: string, n: AllocatedNumber, snapshot: unknown, approval: Approval): Promise<void> {
    const { trx, tenantId } = ctx();
    await trx
      .updateTable('invoice')
      .set({ status: 'issued', seq: n.seq, number_year: n.year, number: n.number, payment_reference_model: n.referenceModel, payment_reference: n.reference, snapshot: canonicalJson(snapshot), snapshot_hash: snapshotHash(snapshot), issued_at: new Date(), issued_by: approval.approvedBy })
      .where('id', '=', id)
      .execute();
    // Delivery picks it up like any issued document (MER, email or post by the customer's route).
    await trx.insertInto('outbox').values({ tenant_id: tenantId, topic: 'invoice.issued', aggregate_type: 'invoice', aggregate_id: id, payload: JSON.stringify({ number: n.number }) }).execute();
  }

  // ---------------------------------------------------------------- reading

  /** The corrections screen: what was corrected already and what is left per line. */
  async forInvoice(invoiceId: string) {
    const { trx } = ctx();
    const inv = await trx.selectFrom('invoice').selectAll().where('id', '=', invoiceId).executeTakeFirst();
    if (!inv) throw new NotFoundError('Invoice', invoiceId);
    const related = await trx
      .selectFrom('invoice')
      .select(['id', 'number', 'document_type', 'invoice_date', 'grand_total', 'currency', 'correction_reason', 'correction_scope', 'corrects_invoice_id', 'replaces_invoice_id'])
      .where('status', '=', 'issued')
      .where((eb) => eb.or([eb('corrects_invoice_id', '=', invoiceId), eb('replaces_invoice_id', '=', invoiceId), eb('id', '=', inv.corrects_invoice_id ?? inv.replaces_invoice_id ?? invoiceId)]))
      .orderBy('seq')
      .execute();
    const view = (r: (typeof related)[number]) => ({ id: r.id, number: r.number, documentType: r.document_type, invoiceDate: r.invoice_date, grandTotal: r.grand_total, currency: r.currency, reason: r.correction_reason, scope: r.correction_scope });
    const correctable = inv.status === 'issued' && inv.document_type === 'invoice';
    const lines = correctable ? await this.correctable(invoiceId) : [];
    const meta = await trx.selectFrom('invoice_line').select(['id', 'position', 'item_code', 'name', 'quantity', 'taxable_amount']).where('invoice_id', '=', invoiceId).orderBy('position').execute();
    const remaining = new Map(remainingCorrectable(lines).map((r) => [r.lineId, r]));
    return {
      correctable,
      correctsInvoice: inv.corrects_invoice_id ? related.filter((r) => r.id === inv.corrects_invoice_id).map(view)[0] ?? null : null,
      replacesInvoice: inv.replaces_invoice_id ? related.filter((r) => r.id === inv.replaces_invoice_id).map(view)[0] ?? null : null,
      replacedBy: related.filter((r) => r.replaces_invoice_id === invoiceId).map(view)[0] ?? null,
      corrections: related.filter((r) => r.corrects_invoice_id === invoiceId).map(view),
      reason: inv.correction_reason,
      lines: correctable
        ? meta.map((m) => ({ lineId: m.id, position: m.position, itemCode: m.item_code, name: m.name, quantity: m.quantity, taxableAmount: m.taxable_amount, remainingQuantity: remaining.get(m.id)?.quantity ?? '0', remainingTaxable: remaining.get(m.id)?.taxableAmount ?? '0.00' }))
        : [],
    };
  }

  // ---------------------------------------------------------------- helpers

  private async original(id: string, lock = false): Promise<Invoice> {
    let q = ctx().trx.selectFrom('invoice').selectAll().where('id', '=', id);
    // Serializes two approvals on the same invoice, so both see each other's corrections.
    if (lock) q = q.forUpdate();
    const inv = await q.executeTakeFirst();
    if (!inv) throw new NotFoundError('Invoice', id);
    if (inv.status !== 'issued') throw new ConflictError('Only issued invoices are corrected; change the source and recalculate a preview instead', 'not_issued');
    if (inv.document_type !== 'invoice') throw new ConflictError(`A ${inv.document_type === 'storno' ? 'storno' : 'credit note'} is not corrected again; correct the original invoice`, 'not_an_invoice');
    const replaced = await ctx().trx.selectFrom('invoice').select('number').where('replaces_invoice_id', '=', id).where('status', '=', 'issued').executeTakeFirst();
    if (replaced) throw new ConflictError(`This invoice was replaced by ${replaced.number}; correct that one instead`, 'replaced');
    return inv;
  }

  /** Original lines with the sums of every correction line already issued against them. */
  private async correctable(invoiceId: string): Promise<CorrectableLine[]> {
    const { trx } = ctx();
    const lines = await trx.selectFrom('invoice_line').selectAll().where('invoice_id', '=', invoiceId).orderBy('position').execute();
    const corrections = await trx
      .selectFrom('invoice_line')
      .innerJoin('invoice', 'invoice.id', 'invoice_line.invoice_id')
      .select(['invoice_line.corrects_line_id', 'invoice_line.quantity', 'invoice_line.net_amount', 'invoice_line.invoice_discount', 'invoice_line.taxable_amount'])
      .where('invoice.corrects_invoice_id', '=', invoiceId)
      .where('invoice.status', '=', 'issued')
      .execute();
    return lines.map((l: Line) => {
      const mine = corrections.filter((c) => c.corrects_line_id === l.id);
      const sum = (k: 'quantity' | 'net_amount' | 'invoice_discount' | 'taxable_amount', places: number) => mine.reduce((s, c) => s.plus(dec(c[k])), dec('0')).toFixed(places);
      if (!l.vat_category || l.vat_rate === null) throw new ValidationError(`Line ${l.position} has no VAT decision`, undefined, 'no_tax_decision');
      return {
        lineId: l.id,
        quantity: l.quantity,
        netAmount: l.net_amount,
        invoiceDiscount: l.invoice_discount,
        taxableAmount: l.taxable_amount,
        vatCategory: l.vat_category as VatCategory,
        vatRate: l.vat_rate,
        exemptionCode: l.exemption_code,
        corrected: { quantity: sum('quantity', 6), netAmount: sum('net_amount', 2), invoiceDiscount: sum('invoice_discount', 2), taxableAmount: sum('taxable_amount', 2) },
      };
    });
  }

  private plan(lines: CorrectableLine[], request: CorrectionRequest, currency: string) {
    try {
      return planCorrection(lines, request, currency);
    } catch (e) {
      if (e instanceof CorrectionError) throw new ValidationError(e.message, undefined, e.code);
      throw e;
    }
  }

  /**
   * The replacement keeps the original tax decisions, so the facts they rest on must not have
   * changed: same buyer country, and a reverse-charge line still needs a valid EU VAT ID.
   * Otherwise the right path is a storno and a new invoice from the next run.
   */
  private async checkReissueBuyer(original: Invoice): Promise<void> {
    const { trx } = ctx();
    const customer = await trx.selectFrom('customer').select(['country', 'vies_status']).where('id', '=', original.customer_id).executeTakeFirstOrThrow();
    const buyer = (original.snapshot as { buyer?: { country?: string } } | null)?.buyer;
    if (buyer?.country && buyer.country !== customer.country) {
      throw new ConflictError(`The customer's country changed (${buyer.country} → ${customer.country}), so the tax must be decided again: issue a storno and bill again in a run`, 'reissue_tax_changed');
    }
    const reverseCharge = await trx.selectFrom('invoice_line').select('id').where('invoice_id', '=', original.id).where('vat_category', '=', 'AE').executeTakeFirst();
    if (reverseCharge && customer.vies_status !== 'valid') throw new ConflictError('Reverse charge needs a VAT ID confirmed in VIES; check the customer first', 'reissue_vies');
  }
}

function toRequest(p: Exclude<CorrectionPayload, { action: 'reissue' }>): CorrectionRequest {
  if (p.action === 'credit_note') return { kind: 'credit_note', lines: p.lines };
  return p.scope === 'full' ? { kind: 'storno', scope: 'full' } : { kind: 'storno', scope: 'partial', lines: p.lines };
}

function actorId(): string | null {
  const c = ctx();
  return c.actor.type === 'user' ? c.actor.id : null;
}

/** Today in Croatia: the date printed on a correction issued now. */
export function zagrebToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb' }).format(now);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Printed under each correction line: which document and line it corrects, in the invoice language. */
function lineRef(original: Invoice, l: Line, kind: 'storno' | 'credit_note'): string {
  const hr = original.language === 'hr';
  if (hr) return `${kind === 'storno' ? 'Storno računa' : 'Odobrenje za račun'} ${original.number}, stavka ${l.position}`;
  return `${kind === 'storno' ? 'Reversal of invoice' : 'Credit on invoice'} ${original.number}, line ${l.position}`;
}

function discountLabel(original: Invoice): string {
  return ((original.discounts as { label?: string }[]).map((d) => d.label).filter(Boolean).join('; ') || (original.language === 'hr' ? 'Popust' : 'Discount'));
}
