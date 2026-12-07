import { Injectable } from '@nestjs/common';
import { NotFoundError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';

/** Reads one invoice with its lines; used by the preview and, later, the PDF and UBL builders. */
@Injectable()
export class InvoicesService {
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
