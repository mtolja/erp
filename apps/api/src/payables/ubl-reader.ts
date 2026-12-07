import { XMLParser } from 'fast-xml-parser';

/** What the AP flow needs from a received UBL 2.1 invoice or credit note (HR CIUS 2025 or plain EN 16931). */
export interface ReceivedUbl {
  documentType: 'invoice' | 'credit_note';
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  currency: string | null;
  supplier: { name: string | null; oib: string | null; vatId: string | null; country: string | null };
  netTotal: string | null;
  vatTotal: string | null;
  total: string | null;
  breakdown: { category: string | null; rate: string | null; taxableAmount: string; taxAmount: string }[];
  lines: { id: string | null; name: string | null; quantity: string | null; unitCode: string | null; netAmount: string; vatCategory: string | null; vatRate: string | null; kpd: string | null }[];
  iban: string | null;
  paymentReference: string | null;
  poReference: string | null;
  deliveryPeriod: string | null;
}

export class UblReadError extends Error {}

/**
 * Reads a received UBL document. Namespace prefixes are ignored (suppliers' software uses
 * different ones); entities beyond the five XML basics are not expanded, so a hostile document
 * cannot pull in files or blow up memory. Missing fields come back as null: the checks explain them.
 */
export function readUbl(xml: string): ReceivedUbl {
  if (/<!DOCTYPE/i.test(xml)) throw new UblReadError('The document has a DOCTYPE; UBL invoices never do, so it is refused');
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, trimValues: true, processEntities: true, htmlEntities: false });
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch (e) {
    throw new UblReadError(`Not well-formed XML: ${(e as Error).message}`);
  }
  const root = (doc.Invoice ?? doc.CreditNote) as Node | undefined;
  if (!root) throw new UblReadError('Neither a UBL Invoice nor a CreditNote');
  const isCredit = Boolean(doc.CreditNote);

  const supplierParty = at(root, 'AccountingSupplierParty', 'Party');
  const endpoint = at(supplierParty, 'EndpointID');
  const vatId = text(at(supplierParty, 'PartyTaxScheme', 'CompanyID'));
  const oibFromEndpoint = attr(endpoint, 'schemeID') === '9934' ? text(endpoint) : null;
  const oibFromVat = vatId && /^HR\d{11}$/.test(vatId) ? vatId.slice(2) : null;
  const totals = at(root, 'LegalMonetaryTotal');
  const taxTotal = list(root, 'TaxTotal').find((t) => attr(at(t, 'TaxAmount'), 'currencyID') === text(at(root, 'DocumentCurrencyCode'))) ?? list(root, 'TaxTotal')[0];
  const means = list(root, 'PaymentMeans')[0];
  const period = at(root, 'InvoicePeriod');

  return {
    documentType: isCredit ? 'credit_note' : 'invoice',
    number: text(at(root, 'ID')),
    issueDate: text(at(root, 'IssueDate')),
    dueDate: text(at(root, 'DueDate')) ?? text(at(means, 'PaymentDueDate')),
    currency: text(at(root, 'DocumentCurrencyCode')),
    supplier: {
      name: text(at(supplierParty, 'PartyLegalEntity', 'RegistrationName')) ?? text(at(supplierParty, 'PartyName', 'Name')),
      oib: oibFromEndpoint ?? oibFromVat,
      vatId,
      country: text(at(supplierParty, 'PostalAddress', 'Country', 'IdentificationCode')),
    },
    netTotal: text(at(totals, 'TaxExclusiveAmount')),
    vatTotal: text(at(taxTotal, 'TaxAmount')),
    total: text(at(totals, 'TaxInclusiveAmount')),
    breakdown: list(taxTotal, 'TaxSubtotal').map((s) => ({
      category: text(at(s, 'TaxCategory', 'ID')),
      rate: text(at(s, 'TaxCategory', 'Percent')),
      taxableAmount: text(at(s, 'TaxableAmount')) ?? '0',
      taxAmount: text(at(s, 'TaxAmount')) ?? '0',
    })),
    lines: list(root, isCredit ? 'CreditNoteLine' : 'InvoiceLine').map((l) => {
      const qty = at(l, isCredit ? 'CreditedQuantity' : 'InvoicedQuantity');
      const kpd = list(at(l, 'Item'), 'CommodityClassification').map((c) => at(c, 'ItemClassificationCode')).find((c) => attr(c, 'listID') === 'CG');
      return {
        id: text(at(l, 'ID')),
        name: text(at(l, 'Item', 'Name')),
        quantity: text(qty),
        unitCode: attr(qty, 'unitCode'),
        netAmount: text(at(l, 'LineExtensionAmount')) ?? '0',
        vatCategory: text(at(l, 'Item', 'ClassifiedTaxCategory', 'ID')),
        vatRate: text(at(l, 'Item', 'ClassifiedTaxCategory', 'Percent')),
        kpd: text(kpd),
      };
    }),
    iban: text(at(means, 'PayeeFinancialAccount', 'ID')),
    paymentReference: text(at(means, 'PaymentID')),
    poReference: text(at(root, 'OrderReference', 'ID')),
    deliveryPeriod: period ? [text(at(period, 'StartDate')), text(at(period, 'EndDate'))].filter(Boolean).join(' – ') || null : null,
  };
}

type Node = Record<string, unknown> | string | undefined;

/** The first child along a path; repeated elements give their first occurrence. */
function at(node: unknown, ...path: string[]): Node {
  let cur: unknown = node;
  for (const key of path) {
    if (cur === undefined || cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[key];
    if (Array.isArray(cur)) cur = cur[0];
  }
  return cur as Node;
}

function list(node: unknown, key: string): Node[] {
  if (!node || typeof node !== 'object') return [];
  const v = (node as Record<string, unknown>)[key];
  if (v === undefined) return [];
  return (Array.isArray(v) ? v : [v]) as Node[];
}

function text(node: unknown): string | null {
  if (node === undefined || node === null) return null;
  if (typeof node === 'string' || typeof node === 'number') return String(node).trim() || null;
  const t = (node as Record<string, unknown>)['#text'];
  return t === undefined ? null : String(t).trim() || null;
}

function attr(node: unknown, name: string): string | null {
  if (!node || typeof node !== 'object') return null;
  const v = (node as Record<string, unknown>)[`@${name}`];
  return v === undefined ? null : String(v);
}
