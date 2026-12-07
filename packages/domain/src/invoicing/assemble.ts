import type { DiscountTarget, InvoiceDiscount } from '../contracts/discounts.js';
import { allocateInvoiceDiscount } from '../contracts/discounts.js';
import { Money } from '../money/money.js';
import type { SplitProfile } from '../parties/countries.js';
import { computeTotals, type DocumentTotals } from '../tax/totals.js';
import type { VatCategory } from '../tax/types.js';

/** Which document of a group: the single combined invoice, or one side of the split. */
export type InvoiceKind = 'combined' | 'licences' | 'services';

/**
 * The split exists because of withholding tax: licence fees are WHT-liable, everything else
 * (platform, maintenance, usage) is not, so it goes on the services invoice (spec §4.4, v2).
 * The item's catalogue WHT type decides, never its description.
 */
export function invoiceKindFor(whtType: string, profile: SplitProfile): InvoiceKind {
  if (profile === 'combined') return 'combined';
  return whtType === 'licence' ? 'licences' : 'services';
}

export interface DraftLine {
  whtType: string;
  /** Line net after the line's own discount, rounded. */
  net: string;
  category: VatCategory;
  rate: string;
  exemptionCode: string | null;
}

export interface AssembledLine<L extends DraftLine> {
  line: L;
  /** This line's share of invoice-level discounts. */
  invoiceDiscount: string;
  /** net − invoiceDiscount: the line's VAT base. */
  taxableAmount: string;
}

export interface AppliedDiscount {
  discountId: string;
  label: string;
  total: string;
  capped: boolean;
}

export interface AssembledInvoice<L extends DraftLine> {
  kind: InvoiceKind;
  lines: AssembledLine<L>[];
  discounts: AppliedDiscount[];
  totals: DocumentTotals;
}

export interface AssemblyProblem {
  code: 'discount_target_ambiguous' | 'discount_without_invoice' | 'discount_capped';
  message: string;
}

/**
 * Turns one contract's priced and taxed lines into the invoice(s) of its group.
 *  - Lines go to an invoice by WHT type when the customer has the split.
 *  - An invoice with no lines is not created (nothing to bill on that side this period).
 *  - Each invoice-level discount applies to the invoice it targets and is spread over that
 *    invoice's lines pro rata, so each line keeps a correct VAT base (spec §4.2 [Guess]).
 *    A fixed discount for "all" on a split customer is refused: it would be given twice or have
 *    to cross the two legal documents.
 */
export function assembleInvoices<L extends DraftLine>(lines: readonly L[], discounts: readonly InvoiceDiscount[], profile: SplitProfile, currency: string): { invoices: AssembledInvoice<L>[]; problems: AssemblyProblem[] } {
  const problems: AssemblyProblem[] = [];
  const order: InvoiceKind[] = profile === 'combined' ? ['combined'] : ['services', 'licences'];
  const byKind = new Map<InvoiceKind, L[]>(order.map((k) => [k, []]));
  for (const line of lines) byKind.get(invoiceKindFor(line.whtType, profile))!.push(line);

  const invoices: AssembledInvoice<L>[] = [];
  for (const kind of order) {
    const kindLines = byKind.get(kind)!;
    if (kindLines.length === 0) continue;
    const shares = kindLines.map(() => Money.zero(currency));
    const applied: AppliedDiscount[] = [];

    for (const d of discounts) {
      if (!appliesTo(d.appliesTo, kind)) continue;
      if (profile === 'wht_split' && d.appliesTo === 'all' && d.kind === 'fixed') continue; // reported once below
      // On a combined invoice a licence- or services-only discount is spread over those lines only.
      const eligible = kindLines.map((l, i) => ({ l, i })).filter(({ l }) => d.appliesTo === 'all' || invoiceKindFor(l.whtType, 'wht_split') === d.appliesTo);
      if (eligible.length === 0) continue;
      const a = allocateInvoiceDiscount(d, eligible.map(({ l }) => l.net), currency);
      a.perLine.forEach((amount, j) => {
        const i = eligible[j]!.i;
        shares[i] = shares[i]!.plus(Money.of(amount, currency));
      });
      applied.push({ discountId: d.id, label: d.label, total: a.total, capped: a.capped });
      if (a.capped) problems.push({ code: 'discount_capped', message: `Discount "${d.label}" is larger than the ${kind} invoice and was capped at ${a.total} ${currency}` });
    }

    const assembled = kindLines.map((line, i) => {
      const taxable = Money.of(line.net, currency).minus(shares[i]!);
      return { line, invoiceDiscount: shares[i]!.toFixed(), taxableAmount: taxable.toFixed() };
    });
    const totals = computeTotals(
      assembled.map((a) => ({ net: Money.of(a.taxableAmount, currency), category: a.line.category, rate: a.line.rate, exemptionCode: a.line.exemptionCode })),
      currency,
    );
    invoices.push({ kind, lines: assembled, discounts: applied, totals });
  }

  for (const d of discounts) {
    if (profile === 'wht_split' && d.appliesTo === 'all' && d.kind === 'fixed') {
      problems.push({ code: 'discount_target_ambiguous', message: `Fixed discount "${d.label}" is for "all" invoices, but this customer gets two; set it to the licence or the services invoice` });
    } else if (!invoices.some((inv) => inv.discounts.some((a) => a.discountId === d.id))) {
      problems.push({ code: 'discount_without_invoice', message: `Discount "${d.label}" targets the ${d.appliesTo} invoice, which has no lines this period` });
    }
  }
  return { invoices, problems };
}

function appliesTo(target: DiscountTarget, kind: InvoiceKind): boolean {
  return target === 'all' || kind === 'combined' || target === kind;
}
