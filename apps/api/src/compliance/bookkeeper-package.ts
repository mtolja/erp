import { firstDay, lastDay } from '@erp/domain';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { ctx } from '../infra/db/context.js';
import type { DocumentsService } from '../documents/documents.service.js';

/**
 * Builds the monthly ZIP for the bookkeeper (spec §11 phase 1E; gap review H7). MER already carries
 * Croatian e-invoices to the bookkeeper, so the package holds what MER does not:
 * - PDFs of issued documents that did not go through MER (foreign customers: email or post);
 * - the documents of approved supplier invoices that did not come through MER;
 * - lists of every document of the month (MER ones included, so the bookkeeper can reconcile);
 * - supplies by country and VAT treatment, with VAT IDs and VIES status (VAT return and ZP).
 *
 * The CSV files use ";" and a decimal comma with a UTF-8 BOM, so Croatian Excel opens them as they are.
 */
export interface PackageContents {
  period: string;
  outbound: { total: number; pdfs: number; viaMer: number; numbers: string[] };
  inbound: { files: number; viaMer: number; pending: number; ids: string[] };
}

export interface BuiltPackage {
  zip: Buffer;
  contents: PackageContents;
}

export async function buildBookkeeperPackage(period: string, documents: DocumentsService): Promise<BuiltPackage> {
  const { trx } = ctx();
  const from = firstDay(period);
  const to = lastDay(period);
  const files: Zippable = {};

  // ---------------------------------------------------------------- outbound
  const outbound = await trx
    .selectFrom('invoice as i')
    .innerJoin('customer as c', 'c.id', 'i.customer_id')
    .leftJoin('mer_document as m', 'm.invoice_id', 'i.id')
    .select(['i.id', 'i.number', 'i.document_type', 'i.invoice_date', 'i.due_date', 'i.currency', 'i.line_net_total', 'i.tax_total', 'i.grand_total', 'i.tax_breakdown', 'i.snapshot', 'c.vies_status', 'c.vies_checked_at', 'c.vies_reference', 'm.state as mer_state', 'm.electronic_id'])
    .where('i.status', '=', 'issued')
    .where('i.invoice_date', '>=', from)
    .where('i.invoice_date', '<=', to)
    .orderBy('i.seq')
    .execute();

  const outRows: string[][] = [];
  const vat = new Map<string, { country: string; vatId: string; vies: string; category: string; rate: string; currency: string; taxable: number; tax: number; docs: number }>();
  let pdfs = 0;
  for (const inv of outbound) {
    const buyer = (inv.snapshot as { buyer: { legalName: string; country: string; oib: string | null; vatId: string | null; taxId: string | null } }).buyer;
    const viaMer = inv.mer_state !== null;
    let file = '';
    if (!viaMer) {
      const pdf = await documents.invoicePdf(inv.id);
      file = `izlazni/${safeName(inv.number!)}.pdf`;
      files[file] = new Uint8Array(pdf.bytes);
      pdfs++;
    }
    const breakdown = inv.tax_breakdown as { category: string; rate: string; taxableAmount: string; taxAmount: string }[];
    outRows.push([inv.number!, docTypeHr(inv.document_type), inv.invoice_date, inv.due_date, buyer.legalName, buyer.country, buyer.oib ?? '', buyer.vatId ?? buyer.taxId ?? '', inv.currency, dec(inv.line_net_total), dec(inv.tax_total), dec(inv.grand_total), breakdown.map((b) => `${b.category} ${b.rate}%`).join(', '), viaMer ? `MER (${inv.electronic_id ?? inv.mer_state})` : 'e-pošta/pošta', file]);
    for (const b of breakdown) {
      const key = [buyer.country, buyer.vatId ?? '', b.category, b.rate, inv.currency].join('|');
      const row = vat.get(key) ?? { country: buyer.country, vatId: buyer.vatId ?? '', vies: inv.vies_status === 'valid' ? `valid ${inv.vies_checked_at?.toISOString().slice(0, 10) ?? ''} ${inv.vies_reference ?? ''}`.trim() : inv.vies_status, category: b.category, rate: b.rate, currency: inv.currency, taxable: 0, tax: 0, docs: 0 };
      row.taxable += Number(b.taxableAmount);
      row.tax += Number(b.taxAmount);
      row.docs++;
      vat.set(key, row);
    }
  }
  files['izlazni_racuni.csv'] = csv(['Broj', 'Vrsta', 'Datum', 'Dospijeće', 'Kupac', 'Država', 'OIB', 'PDV ID / porezni broj', 'Valuta', 'Osnovica', 'PDV', 'Ukupno', 'Porezne kategorije', 'Dostava', 'Datoteka u paketu'], outRows);
  files['pdv_po_drzavama.csv'] = csv(
    ['Država', 'PDV ID kupca', 'VIES', 'Porezna kategorija', 'Stopa %', 'Valuta', 'Osnovica', 'PDV', 'Broj dokumenata'],
    [...vat.values()].sort((a, b) => a.country.localeCompare(b.country) || a.vatId.localeCompare(b.vatId)).map((r) => [r.country, r.vatId, r.vies, r.category, r.rate, r.currency, dec(r.taxable.toFixed(2)), dec(r.tax.toFixed(2)), String(r.docs)]),
  );

  // ---------------------------------------------------------------- inbound
  // A non-MER supplier invoice goes to the bookkeeper once, in the first package sent after its
  // approval, even if it is dated in an earlier month.
  const alreadySent = new Set<string>();
  for (const p of await trx.selectFrom('bookkeeper_package').select('contents').where('state', '=', 'sent').where('period', '!=', from).execute()) {
    for (const id of (p.contents as PackageContents).inbound.ids) alreadySent.add(id);
  }
  const inbound = await trx
    .selectFrom('supplier_invoice as s')
    .leftJoin('supplier as sp', 'sp.id', 's.supplier_id')
    .select(['s.id', 's.source', 's.state', 's.number', 's.issue_date', 's.due_date', 's.currency', 's.net_total', 's.vat_total', 's.total', 's.tax_treatment', 's.cost_center', 's.mer_electronic_id', 's.paid_on', 'sp.name', 'sp.country', 'sp.oib', 'sp.vat_id'])
    .where('s.state', 'in', ['received', 'in_approval', 'approved', 'paid'])
    .where('s.issue_date', '<=', to)
    .orderBy('s.issue_date')
    .execute();
  const inRows: string[][] = [];
  const ids: string[] = [];
  let viaMer = 0;
  let pending = 0;
  for (const s of inbound) {
    const decided = s.state === 'approved' || s.state === 'paid';
    if (s.source === 'mer') {
      // MER carries these; list the ones of this month for reconciliation.
      if (!decided || s.issue_date! < from) continue;
      viaMer++;
      inRows.push(inRow(s, `MER (${s.mer_electronic_id})`, ''));
      continue;
    }
    if (alreadySent.has(s.id)) continue;
    if (!decided) {
      pending++;
      continue;
    }
    const docs = await trx.selectFrom('supplier_document').select(['file_name', 'bytes']).where('supplier_invoice_id', '=', s.id).orderBy('created_at').execute();
    const dir = `ulazni/${safeName(`${s.name ?? 'dobavljac'}_${s.number ?? s.id}`)}`;
    for (const d of docs) files[`${dir}/${safeName(d.file_name)}`] = new Uint8Array(d.bytes);
    ids.push(s.id);
    inRows.push(inRow(s, 'izvan MER-a', docs.length ? `${dir}/` : ''));
  }
  files['ulazni_racuni.csv'] = csv(['Dobavljač', 'Država', 'OIB', 'PDV ID', 'Broj', 'Datum', 'Dospijeće', 'Valuta', 'Osnovica', 'PDV', 'Ukupno', 'Porezni tretman', 'Mjesto troška', 'Status', 'Plaćeno', 'Izvor', 'Datoteke u paketu'], inRows);

  const contents: PackageContents = {
    period,
    outbound: { total: outbound.length, pdfs, viaMer: outbound.length - pdfs, numbers: outbound.map((o) => o.number!) },
    inbound: { files: ids.length, viaMer, pending, ids },
  };
  files['PROCITAJ.txt'] = strToU8(readme(contents));
  // Fixed timestamps keep the ZIP identical for identical content.
  const zip = zipSync(files, { level: 6, mtime: new Date(`${to}T12:00:00Z`) });
  return { zip: Buffer.from(zip), contents };
}

type InboundRow = { name: string | null; country: string | null; oib: string | null; vat_id: string | null; number: string | null; issue_date: string | null; due_date: string | null; currency: string | null; net_total: string | null; vat_total: string | null; total: string | null; tax_treatment: string | null; cost_center: string | null; state: string; paid_on: string | null };

function inRow(s: InboundRow, source: string, file: string): string[] {
  return [s.name ?? '', s.country ?? '', s.oib ?? '', s.vat_id ?? '', s.number ?? '', s.issue_date ?? '', s.due_date ?? '', s.currency ?? '', dec(s.net_total), dec(s.vat_total), dec(s.total), s.tax_treatment ?? '', s.cost_center ?? '', s.state === 'paid' ? 'plaćeno' : 'odobreno', s.paid_on ?? '', source, file];
}

function readme(c: PackageContents): string {
  return [
    `Paket za knjigovođu za ${c.period.slice(5)}/${c.period.slice(0, 4)}`,
    '',
    'Hrvatske e-račune (izlazne i ulazne) preuzimate izravno u MER-u; ovdje su samo za usklađivanje u popisima.',
    '',
    `izlazni_racuni.csv   svi izdani dokumenti mjeseca (${c.outbound.total}); ${c.outbound.viaMer} preko MER-a`,
    `izlazni/             PDF dokumenata koji nisu išli preko MER-a (${c.outbound.pdfs})`,
    'pdv_po_drzavama.csv  osnovica i PDV po državi, PDV ID-u kupca i poreznoj kategoriji (PDV prijava, ZP), sa statusom VIES provjere',
    `ulazni_racuni.csv    odobreni ulazni računi: ${c.inbound.files} izvan MER-a s datotekama, ${c.inbound.viaMer} preko MER-a`,
    'ulazni/              izvorni dokumenti ulaznih računa izvan MER-a, nepromijenjeni',
    c.inbound.pending ? `\nNa provjeri je još ${c.inbound.pending} ulaznih računa izvan MER-a; stići će u sljedećem paketu nakon odobrenja.` : '',
    '',
    'CSV: razdjelnik ";", decimalni zarez, UTF-8.',
    '',
    '---',
    `Bookkeeper package for ${c.period}. Croatian e-invoices come through MER; this package holds PDFs of documents that did not, the source files of non-MER supplier invoices, lists of all documents, and supplies by country and VAT treatment.`,
  ].join('\r\n');
}

function csv(header: string[], rows: string[][]): Uint8Array {
  const cell = (v: string) => (/[";\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const text = [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
  return strToU8('﻿' + text + '\r\n');
}

/** Amounts with a decimal comma for Croatian Excel. */
function dec(v: string | null): string {
  return v === null ? '' : v.replace('.', ',');
}

function safeName(s: string): string {
  // Control characters are not allowed in ZIP entry names on Windows, so they are replaced on purpose.
  // eslint-disable-next-line no-control-regex
  return s.normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'datoteka';
}

function docTypeHr(t: string): string {
  return ({ invoice: 'račun', storno: 'storno', credit_note: 'odobrenje' } as Record<string, string>)[t] ?? t;
}
