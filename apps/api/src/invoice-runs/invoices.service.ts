import { Injectable } from '@nestjs/common';
import { NotFoundError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';

/** Reads one invoice with its lines; used by the preview and, later, the PDF and UBL builders. */
@Injectable()
export class InvoicesService {
  /** Issued invoices, newest first (previews live on their run). */
  async listIssued(filter: { customerId?: string; search?: string }) {
    let q = ctx()
      .trx.selectFrom('invoice')
      .innerJoin('customer', 'customer.id', 'invoice.customer_id')
      .select(['invoice.id', 'invoice.number', 'invoice.kind', 'invoice.document_type', 'invoice.invoice_date', 'invoice.due_date', 'invoice.customer_id', 'customer.legal_name', 'invoice.currency', 'invoice.grand_total', 'invoice.payment_reference_model', 'invoice.payment_reference', 'invoice.group_id'])
      .where('invoice.status', '=', 'issued')
      .orderBy('invoice.issued_at', 'desc')
      .orderBy('invoice.seq', 'desc')
      .limit(500);
    if (filter.customerId) q = q.where('invoice.customer_id', '=', filter.customerId);
    if (filter.search) q = q.where((eb) => eb.or([eb('invoice.number', 'ilike', `%${filter.search}%`), eb('customer.legal_name', 'ilike', `%${filter.search}%`)]));
    return (await q.execute()).map((r) => ({
      id: r.id,
      number: r.number,
      kind: r.kind,
      documentType: r.document_type,
      invoiceDate: r.invoice_date,
      dueDate: r.due_date,
      customerId: r.customer_id,
      customerName: r.legal_name,
      currency: r.currency,
      grandTotal: r.grand_total,
      paymentReference: r.payment_reference ? `${r.payment_reference_model} ${r.payment_reference}` : null,
      groupId: r.group_id,
    }));
  }

  async get(id: string) {
    const { trx } = ctx();
    const inv = await trx
      .selectFrom('invoice')
      .innerJoin('customer', 'customer.id', 'invoice.customer_id')
      .selectAll('invoice')
      .select(['customer.legal_name as customer_name', 'customer.number as customer_number'])
      .where('invoice.id', '=', id)
      .executeTakeFirst();
    if (!inv) throw new NotFoundError('Invoice', id);
    const lines = await trx.selectFrom('invoice_line').selectAll().where('invoice_id', '=', id).orderBy('position').execute();
    return {
      id: inv.id,
      runId: inv.run_id,
      groupId: inv.group_id,
      kind: inv.kind,
      documentType: inv.document_type,
      status: inv.status,
      customerId: inv.customer_id,
      customerName: inv.customer_name,
      customerNumber: inv.customer_number,
      contractId: inv.contract_id,
      contractNumber: inv.contract_number,
      poNumber: inv.po_number,
      currency: inv.currency,
      language: inv.language,
      invoiceDate: inv.invoice_date,
      dueDate: inv.due_date,
      servicePeriod: { start: inv.service_period_start, end: inv.service_period_end },
      number: inv.number,
      paymentReference: inv.payment_reference ? { model: inv.payment_reference_model, reference: inv.payment_reference } : null,
      issuedAt: inv.issued_at,
      snapshotHash: inv.snapshot_hash,
      lineNetTotal: inv.line_net_total,
      taxTotal: inv.tax_total,
      grandTotal: inv.grand_total,
      taxBreakdown: inv.tax_breakdown,
      discounts: inv.discounts,
      legalTexts: inv.legal_texts,
      problems: inv.problems,
      lines: lines.map((l) => ({
        position: l.position,
        sourceType: l.source_type,
        itemCode: l.item_code,
        name: l.name,
        note: l.note,
        unitCode: l.unit_code,
        quantity: l.quantity,
        unitPrice: l.unit_price,
        fraction: l.fraction,
        grossAmount: l.gross_amount,
        lineDiscountPercent: l.line_discount_percent,
        lineDiscountAmount: l.line_discount_amount,
        netAmount: l.net_amount,
        invoiceDiscount: l.invoice_discount,
        taxableAmount: l.taxable_amount,
        servicePeriod: { start: l.service_period_start, end: l.service_period_end },
        explanation: l.explanation,
        whtType: l.wht_type,
        vatCategory: l.vat_category,
        vatRate: l.vat_rate,
        exemptionCode: l.exemption_code,
        kpdCode: l.kpd_code,
        taxDecision: l.tax_decision,
      })),
    };
  }
}
