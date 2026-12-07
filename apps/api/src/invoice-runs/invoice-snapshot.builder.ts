import { Injectable } from '@nestjs/common';
import { DocumentTemplatesService } from '../documents/document-templates.service.js';
import { ctx } from '../infra/db/context.js';
import { InvoicesService } from './invoices.service.js';

export interface SnapshotNumber {
  number: string;
  referenceModel: string;
  reference: string;
  seq: number;
  year: number;
}

export interface SnapshotApproval {
  requestedBy: string;
  approvedBy: string | null;
  approvalId: string;
}

/**
 * Everything a printed or e-invoice needs: seller, buyer, bank account, lines, tax decisions,
 * totals, wording and template settings. At issue it is frozen into the invoice (with number and
 * approval); PDFs and UBL are generated from it, never from live data. Previews use the same shape
 * built from today's data, without number and approval, so they print exactly like the real thing.
 */
@Injectable()
export class InvoiceSnapshotBuilder {
  constructor(
    private readonly invoices: InvoicesService,
    private readonly templates: DocumentTemplatesService,
  ) {}

  async build(invoiceId: string, n: SnapshotNumber | null, approval: SnapshotApproval | null) {
    const { trx } = ctx();
    const inv = await this.invoices.get(invoiceId);
    const seller = await trx.selectFrom('legal_entity').selectAll().executeTakeFirstOrThrow();
    const customer = await trx.selectFrom('customer').selectAll().where('id', '=', inv.customerId).executeTakeFirstOrThrow();
    const bank = customer.receiving_bank_account_id ? await trx.selectFrom('seller_bank_account').select(['bank', 'iban', 'bic']).where('id', '=', customer.receiving_bank_account_id).executeTakeFirst() : undefined;
    const account = await trx
      .selectFrom('invoice')
      .innerJoin('billing_account', 'billing_account.id', 'invoice.billing_account_id')
      .select(['billing_account.code', 'billing_account.name'])
      .where('invoice.id', '=', invoiceId)
      .executeTakeFirstOrThrow();
    const { problems: _p, runId: _r, status: _s, issuedAt: _i, snapshotHash: _h, ...document } = inv;
    // HR-BT-4/5: Croatian e-invoices name the operator who issued them. The approver issues the
    // run; the company's OIB stands in for the person's (Fiscalisation Act Art. 8(4), GUESS).
    const approver = approval?.approvedBy ? await trx.selectFrom('app_user').select('display_name').where('id', '=', approval.approvedBy).executeTakeFirst() : undefined;
    return {
      schema: 'erp.invoice.snapshot/1',
      ...document,
      number: n?.number ?? null,
      sequence: n ? { year: n.year, seq: n.seq } : null,
      paymentReference: n ? { model: n.referenceModel, reference: n.reference } : null,
      seller: { name: seller.name, oib: seller.oib, vatId: seller.vat_id, street: seller.street, postalCode: seller.postal_code, city: seller.city, country: seller.country, email: seller.email },
      sellerBankAccount: bank ?? null,
      buyer: { number: customer.number, legalName: customer.legal_name, country: customer.country, oib: customer.oib, vatId: customer.vat_id, taxId: customer.tax_id, street: customer.street, postalCode: customer.postal_code, city: customer.city, deliveryRoute: customer.delivery_route, viesStatus: customer.vies_status, viesReference: customer.vies_reference },
      billingAccount: account,
      template: await this.templates.resolveFor(customer.document_layout),
      operator: approver ? { oib: seller.oib, name: approver.display_name } : null,
      approval,
    };
  }
}
