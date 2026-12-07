import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { dec, epcPayload, hub3Payload, paymentCodeKind } from '@erp/domain';
import { ctx } from '../infra/db/context.js';
import type { DocumentLayout } from '../infra/db/schema.js';
import { InvoiceSnapshotBuilder } from '../invoice-runs/invoice-snapshot.builder.js';
import { epcQrPng, hub3Png, pngDataUrl } from './barcodes.js';
import { DocumentTemplatesService } from './document-templates.service.js';
import type { InvoiceDocument } from './invoice-document.js';
import { invoiceDocDefinition, type PdfImages } from './invoice-pdf.js';
import { docLanguage, label } from './labels.js';
import { renderPdf } from './pdf.renderer.js';
import { DEFAULT_TEMPLATE } from './template-settings.js';
import { NotFoundError } from '../common/errors.js';

export interface RenderedPdf {
  bytes: Buffer;
  fileName: string;
  preview: boolean;
  /** For issued invoices: which stored version this is and its hash. */
  artifact: { version: number; sha256: string } | null;
}

/**
 * Invoice PDFs. An issued invoice is drawn once from its frozen snapshot and the file is stored
 * (spec §4.6: the document as issued is kept); later downloads return the stored file. A preview
 * is drawn fresh each time from live data, with a PREVIEW watermark and no payment code.
 */
@Injectable()
export class DocumentsService {
  private readonly log = new Logger(DocumentsService.name);

  constructor(
    private readonly snapshots: InvoiceSnapshotBuilder,
    private readonly templates: DocumentTemplatesService,
  ) {}

  async invoicePdf(invoiceId: string, opts: { layout?: DocumentLayout } = {}): Promise<RenderedPdf> {
    const { trx } = ctx();
    const inv = await trx.selectFrom('invoice').select(['id', 'status', 'snapshot', 'number']).where('id', '=', invoiceId).executeTakeFirst();
    if (!inv) throw new NotFoundError('Invoice', invoiceId);

    if (inv.status === 'issued') {
      const stored = await this.storedPdf(invoiceId);
      if (stored) return { bytes: stored.bytes, fileName: fileNameFor(inv.number), preview: false, artifact: { version: stored.version, sha256: stored.sha256 } };
      const doc = inv.snapshot as unknown as InvoiceDocument;
      // Snapshots frozen before templates existed print with the built-in defaults.
      doc.template ??= DEFAULT_TEMPLATE;
      const bytes = await this.render(doc, false);
      const artifact = await this.storeOriginal(invoiceId, bytes);
      return { bytes: artifact.bytes, fileName: fileNameFor(inv.number), preview: false, artifact: { version: artifact.version, sha256: artifact.sha256 } };
    }

    const doc = (await this.snapshots.build(invoiceId, null, null)) as unknown as InvoiceDocument;
    // Trying another layout on a preview is how a person compares them (mockup "PDF preview").
    if (opts.layout) doc.template = { ...doc.template, layout: opts.layout };
    return { bytes: await this.render(doc, true), fileName: `preview-${invoiceId.slice(0, 8)}.pdf`, preview: true, artifact: null };
  }

  /** Stored PDF versions of an issued invoice, newest first (metadata only). */
  async artifacts(invoiceId: string) {
    return ctx().trx.selectFrom('document_artifact').select(['version', 'kind', 'sha256', 'reason', 'created_at as createdAt']).where('invoice_id', '=', invoiceId).orderBy('version', 'desc').execute();
  }

  private async render(doc: InvoiceDocument, preview: boolean): Promise<Buffer> {
    const images: PdfImages = {};
    if (doc.template.logoSha256) {
      const logo = await this.templates.asset(doc.template.logoSha256);
      images.logo = pngDataUrl(logo.bytes, logo.mediaType);
    }
    const code = preview ? null : await paymentCodeImage(doc);
    if (code) images.paymentCode = code;
    const started = Date.now();
    const bytes = await renderPdf(invoiceDocDefinition(doc, images, { preview }));
    this.log.log({ msg: 'invoice pdf rendered', number: doc.number, preview, layout: doc.template.layout, bytes: bytes.length, ms: Date.now() - started });
    return bytes;
  }

  private async storedPdf(invoiceId: string) {
    return ctx().trx.selectFrom('document_artifact').select(['version', 'sha256', 'bytes']).where('invoice_id', '=', invoiceId).where('kind', '=', 'pdf').orderBy('version', 'desc').executeTakeFirst();
  }

  /** Two first downloads at once both render; the first insert wins and both return that file. */
  private async storeOriginal(invoiceId: string, bytes: Buffer) {
    const c = ctx();
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await c.trx
      .insertInto('document_artifact')
      .values({ tenant_id: c.tenantId, invoice_id: invoiceId, kind: 'pdf', version: 1, media_type: 'application/pdf', sha256, bytes, reason: 'original', created_by: c.actor.type === 'user' ? c.actor.id : null })
      .onConflict((oc) => oc.columns(['invoice_id', 'kind', 'version']).doNothing())
      .execute();
    const stored = await this.storedPdf(invoiceId);
    if (!stored) throw new Error(`PDF for invoice ${invoiceId} was not stored`);
    return stored;
  }
}

/** HUB3 for Croatian payers, EPC QR otherwise; nothing for non-euro, zero or negative amounts. */
async function paymentCodeImage(doc: InvoiceDocument): Promise<PdfImages['paymentCode'] | null> {
  const kind = paymentCodeKind(doc.buyer.country, doc.currency);
  if (!kind || !doc.sellerBankAccount || !doc.paymentReference || dec(doc.grandTotal).lte(0)) return null;
  const lang = docLanguage(doc.language);
  const input = {
    currency: doc.currency,
    amount: doc.grandTotal,
    payer: { name: doc.buyer.legalName, street: doc.buyer.street, city: `${doc.buyer.postalCode} ${doc.buyer.city}` },
    payee: { name: doc.seller.name, street: doc.seller.street, city: `${doc.seller.postalCode} ${doc.seller.city}`, iban: doc.sellerBankAccount.iban, bic: doc.sellerBankAccount.bic },
    referenceModel: doc.paymentReference.model,
    reference: doc.paymentReference.reference,
    description: `${label(doc.documentType, lang)} ${doc.number ?? ''}`.trim(),
  };
  const png = kind === 'hub3' ? await hub3Png(hub3Payload(input)) : await epcQrPng(epcPayload(input));
  return { kind, dataUrl: pngDataUrl(png) };
}

function fileNameFor(number: string | null): string {
  return `invoice-${(number ?? 'draft').replace(/[^0-9A-Za-z-]/g, '_')}.pdf`;
}
