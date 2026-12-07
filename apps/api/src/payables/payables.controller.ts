import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { READ_ALL_ROLES, Roles } from '../auth/decorators.js';
import { ValidationError } from '../common/errors.js';
import { parse } from '../common/validation.js';
import { MerInboxService } from './mer-inbox.service.js';
import { SupplierInvoicesService, type SupplierInvoiceInput } from './supplier-invoices.service.js';
import { SuppliersService } from './suppliers.service.js';

/** Who can see Ulazni računi: everyone who reads finance data, plus the entry role. */
const AP_READERS = [...READ_ALL_ROLES, 'supplier_invoice_entry', 'ap_clerk'];
/** Designated staff enter non-MER invoices (decided 7 Dec 2026, role "Supplier invoice entry"). */
const ENTRY = ['supplier_invoice_entry', 'ap_clerk', 'billing_admin', 'finance_approver', 'org_owner'];
/** Review: release holds, reject. Approval itself goes through the approvals inbox (finance_approver/org_owner). */
const REVIEW = ['ap_clerk', 'finance_approver', 'billing_admin', 'org_owner'];
/** Phase 1 has no payment batches: whoever pays in the bank marks the invoice paid. */
const PAYERS = ['treasury', 'finance_approver', 'org_owner'];
/** Supplier master data. Bank details still need finance approval. */
const SUPPLIER_EDITORS = ['ap_clerk', 'supplier_invoice_entry', 'billing_admin', 'finance_approver', 'org_owner'];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date as yyyy-mm-dd');
const amount = z.string().trim().regex(/^-?\d+(\.\d{1,2})?$/, 'An amount with up to 2 decimals, e.g. 1250.00');
const text = (max: number) => z.string().trim().max(max);
const reason = z.string().trim().min(3).max(1000);

const supplierSchema = z.object({
  name: text(200).min(1),
  country: z.string().regex(/^[A-Z]{2}$/, 'A two-letter country code, e.g. HR'),
  oib: text(11).nullable().default(null),
  vatId: text(30).nullable().default(null),
  taxId: text(40).nullable().default(null),
  street: text(200).nullable().default(null),
  postalCode: text(20).nullable().default(null),
  city: text(100).nullable().default(null),
  emailDomains: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'A domain such as supplier.hr')).max(20).default([]),
  paymentTermsDays: z.number().int().min(0).max(365).default(30),
  defaultCostCenter: text(60).nullable().default(null),
});

const invoiceSchema = z
  .object({
    supplierId: z.string().uuid().nullable(),
    number: text(100).nullable(),
    issueDate: isoDate.nullable(),
    dueDate: isoDate.nullable(),
    deliveryPeriod: text(100).nullable(),
    currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
    netTotal: amount.nullable(),
    vatTotal: amount.nullable(),
    total: amount.nullable(),
    iban: text(40).nullable(),
    paymentReference: text(140).nullable(),
    poReference: text(100).nullable(),
    taxTreatment: z.enum(['domestic_vat', 'reverse_charge_eu', 'import_non_eu', 'no_vat']).nullable(),
    costCenter: text(60).nullable(),
    description: text(2000).nullable(),
  })
  .partial();

@Controller()
export class PayablesController {
  constructor(
    private readonly suppliers: SuppliersService,
    private readonly invoices: SupplierInvoicesService,
    private readonly inbox: MerInboxService,
  ) {}

  // ------------------------------------------------------------------ suppliers

  @Roles(...AP_READERS)
  @Get('suppliers')
  listSuppliers() {
    return this.suppliers.list();
  }

  @Roles(...AP_READERS)
  @Get('suppliers/:id')
  getSupplier(@Param('id', ParseUUIDPipe) id: string) {
    return this.suppliers.get(id);
  }

  @Roles(...SUPPLIER_EDITORS)
  @Post('suppliers')
  createSupplier(@Body() body: unknown) {
    return this.suppliers.create(parse(supplierSchema, body));
  }

  @Roles(...SUPPLIER_EDITORS)
  @Put('suppliers/:id')
  updateSupplier(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.suppliers.update(id, parse(supplierSchema.extend({ status: z.enum(['active', 'blocked']).default('active') }), body));
  }

  /** A new IBAN takes effect when finance approves it (maker-checker, gap review C5). */
  @Roles(...SUPPLIER_EDITORS)
  @Post('suppliers/:id/bank-accounts')
  requestBankAccount(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parse(z.object({ iban: text(40).min(15), verification: z.string().trim().min(10).max(1000), replaceExisting: z.boolean().default(false), reason }), body);
    return this.suppliers.requestBankAccount(id, b);
  }

  @Roles('finance_approver', 'org_owner')
  @Post('suppliers/:id/bank-accounts/:accountId/end')
  endBankAccount(@Param('id', ParseUUIDPipe) id: string, @Param('accountId', ParseUUIDPipe) accountId: string, @Body() body: unknown) {
    return this.suppliers.endBankAccount(id, accountId, parse(z.object({ reason }), body).reason);
  }

  // ------------------------------------------------------------------ supplier invoices

  @Roles(...AP_READERS)
  @Get('supplier-invoices')
  list(@Query() query: unknown) {
    const q = parse(z.object({ state: z.enum(['draft', 'received', 'in_approval', 'approved', 'rejected', 'paid']).optional(), supplierId: z.string().uuid().optional() }), query);
    return this.invoices.list(q);
  }

  @Roles(...AP_READERS)
  @Get('supplier-invoices/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(id);
  }

  /** A non-MER invoice: starts as a draft, the document is attached next. */
  @Roles(...ENTRY)
  @Post('supplier-invoices')
  create(@Body() body: unknown) {
    return this.invoices.createManual(parse(invoiceSchema, body) as SupplierInvoiceInput);
  }

  @Roles(...ENTRY)
  @Put('supplier-invoices/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.invoices.update(id, parse(invoiceSchema, body) as SupplierInvoiceInput);
  }

  /** Attach the document: the body is the file itself (PDF, PNG, JPEG or XML) with its Content-Type. */
  @Roles(...ENTRY)
  @Post('supplier-invoices/:id/documents')
  addDocument(@Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Headers('x-file-name') fileName: string | undefined) {
    if (!Buffer.isBuffer(req.body)) throw new ValidationError('Send the file as the request body with Content-Type application/pdf, image/png, image/jpeg or application/xml', undefined, 'unsupported_type');
    const name = decodeURIComponent(fileName ?? '').replace(/[\\/]/g, '_').slice(0, 200) || 'document';
    return this.invoices.addDocument(id, { fileName: name, mediaType: String(req.headers['content-type']).split(';')[0]!.trim(), bytes: req.body });
  }

  @Roles(...AP_READERS)
  @Get('supplier-invoices/:id/documents/:documentId')
  async document(@Param('id', ParseUUIDPipe) id: string, @Param('documentId', ParseUUIDPipe) documentId: string, @Res({ passthrough: true }) res: Response) {
    const d = await this.invoices.document(id, documentId);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(d.fileName)}"`);
    // Supplier files are untrusted: never let the browser run them as part of our site.
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(d.bytes, { type: d.mediaType });
  }

  /** Sends the invoice to the approvals inbox; a second person approves it there. */
  @Roles(...ENTRY)
  @Post('supplier-invoices/:id/submit')
  submit(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.invoices.submit(id, parse(z.object({ reason: reason.default('Please approve') }), body ?? {}).reason);
  }

  @Roles(...REVIEW)
  @Post('supplier-invoices/:id/release-hold')
  releaseHold(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.invoices.releaseHold(id, parse(z.object({ note: z.string().trim().min(10).max(1000) }), body).note);
  }

  @Roles(...REVIEW)
  @Post('supplier-invoices/:id/reject')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.invoices.reject(id, parse(z.object({ reasonType: z.enum(['N', 'U', 'O']), reason }), body));
  }

  @Roles(...REVIEW)
  @Post('supplier-invoices/:id/rejection-report/retry')
  async retryRejectionReport(@Param('id', ParseUUIDPipe) id: string) {
    await this.inbox.retryRejectionReport(id);
    return this.invoices.get(id);
  }

  @Roles(...PAYERS)
  @Post('supplier-invoices/:id/paid')
  markPaid(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.invoices.markPaid(id, parse(z.object({ paidOn: isoDate, reference: text(140).nullable().default(null) }), body));
  }

  /** Read the MER inbox now instead of waiting for the next 15-minute poll. */
  @Roles(...ENTRY)
  @Post('supplier-invoices/mer-inbox/poll')
  async pollInbox() {
    await this.inbox.requestPoll();
    return { queued: true };
  }
}
