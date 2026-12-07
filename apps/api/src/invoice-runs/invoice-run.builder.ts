import { Injectable, Logger } from '@nestjs/common';
import {
  addDays,
  assembleInvoices,
  legalText,
  monthPeriod,
  type BillingMonth,
  type DraftLine,
  type SplitProfile,
  type TaxDecision,
  type TaxRuleSet,
} from '@erp/domain';
import { ContractCharges, type MonthCharges } from '../contracts/contract-charges.js';
import { CustomersService, type CustomerRow } from '../customers/customers.service.js';
import { ctx } from '../infra/db/context.js';
import { TaxService } from '../tax/tax.service.js';
import { UsageCharges, type MonthUsage } from '../usage/usage-charges.js';

export interface Problem {
  /** block = the run cannot be approved until the source is fixed; warn = shown to the approver. */
  severity: 'block' | 'warn';
  code: string;
  message: string;
}

/** A charge from a contract, priced, taxed and named in the invoice language: one future invoice line. */
interface PricedLine extends DraftLine {
  sourceType: 'recurring' | 'one_time' | 'usage';
  contractLineId: string | null;
  oneTimeChargeId: string | null;
  /** Usage only: the contract usage line, and on the first line of each rated group its records. */
  contractUsageLineId: string | null;
  usageRecordIds: string[] | null;
  usageQuantity: string | null;
  itemId: string;
  itemCode: string;
  name: string;
  note: string;
  unitCode: string;
  quantity: string;
  unitPrice: string;
  fraction: string;
  gross: string;
  lineDiscountPercent: string | null;
  lineDiscount: string;
  periodStart: string;
  periodEnd: string;
  explanation: string;
  decision: TaxDecision;
  kpdCode: string | null;
}

/**
 * Builds the preview invoices of a run (spec §4.4 steps 1-2). For each active contract it takes the
 * month's charges, decides tax per line, splits by WHT type where the customer has the split,
 * spreads invoice-level discounts and checks everything that must be right before issuing.
 * Problems never stop the calculation: they are stored on the invoice so the preview shows all of them.
 */
@Injectable()
export class InvoiceRunBuilder {
  private readonly log = new Logger(InvoiceRunBuilder.name);

  constructor(
    private readonly charges: ContractCharges,
    private readonly customers: CustomersService,
    private readonly tax: TaxService,
    private readonly usage: UsageCharges,
  ) {}

  async build(runId: string, month: BillingMonth, invoiceDate: string): Promise<{ invoices: number; contracts: number }> {
    const { trx } = ctx();
    const period = monthPeriod(month);
    const contracts = await trx
      .selectFrom('contract')
      .select(['id', 'number'])
      .where('status', '=', 'active')
      .where('start_date', '<=', period.end)
      .where((eb) => eb.or([eb('end_date', 'is', null), eb('end_date', '>=', period.start)]))
      .orderBy('number')
      .execute();
    const ruleSets = await this.tax.ruleSets();

    let invoices = 0;
    for (const c of contracts) {
      const monthCharges = await this.charges.forMonth(c.id, month);
      const monthUsage = await this.usage.forMonth(c.id, month);
      const usageSteps = monthUsage.groups.reduce((n, g) => n + g.steps.length, 0);
      if (monthCharges.recurring.length + monthCharges.oneTime.length + usageSteps === 0 && monthCharges.problems.length === 0 && !monthUsage.problems.some((p) => p.severity === 'block')) continue;
      invoices += await this.buildForContract(runId, monthCharges, monthUsage, invoiceDate, ruleSets);
    }
    this.log.log({ msg: 'invoice run calculated', runId, month, contracts: contracts.length, invoices });
    return { invoices, contracts: contracts.length };
  }

  private async buildForContract(runId: string, mc: MonthCharges, mu: MonthUsage, invoiceDate: string, ruleSets: TaxRuleSet[]): Promise<number> {
    const { trx, tenantId } = ctx();
    const contract = await trx.selectFrom('contract').selectAll().where('id', '=', mc.contractId).executeTakeFirstOrThrow();
    const customer = await this.customers.row(contract.customer_id);
    const lang = customer.language;
    const groupProblems: Problem[] = [];

    for (const r of await this.customers.readinessFor(customer)) groupProblems.push({ severity: 'block', code: `customer.${r.code}`, message: `${customer.legal_name}: ${r.message}` });
    for (const p of mc.problems) groupProblems.push({ severity: 'block', code: `contract.${p.code}`, message: `${contract.number}: ${p.message}` });
    for (const p of mu.problems) groupProblems.push({ severity: p.severity, code: `usage.${p.code}`, message: p.message });
    if (contract.po_valid_to && contract.po_valid_to < invoiceDate) {
      groupProblems.push({ severity: 'warn', code: 'po_expired', message: `${contract.number}: PO ${contract.po_number ?? ''} expired on ${contract.po_valid_to}` });
    }

    // Price, tax, KPD and name for every charge.
    const sources = [
      ...mc.recurring.map((r) => ({ sourceType: 'recurring' as const, contractLineId: r.lineId, oneTimeChargeId: null, contractUsageLineId: null, usageRecordIds: null, usageQuantity: null, itemId: r.itemId, itemCode: r.itemCode, whtType: r.whtType, unitCode: r.unitCode, note: r.note, quantity: r.quantity, unitPrice: r.unitPrice, fraction: r.fraction, gross: r.grossAmount, lineDiscountPercent: r.discountPercent, lineDiscount: r.discountAmount, net: r.netAmount, periodStart: r.servicePeriod.start, periodEnd: r.servicePeriod.end, explanation: r.explanation })),
      ...mc.oneTime.map((o) => ({ sourceType: 'one_time' as const, contractLineId: null, oneTimeChargeId: o.chargeId, contractUsageLineId: null, usageRecordIds: null, usageQuantity: null, itemId: o.itemId, itemCode: o.itemCode, whtType: o.whtType, unitCode: o.unitCode, note: o.note, quantity: o.quantity, unitPrice: o.unitPrice, fraction: '1', gross: o.grossAmount, lineDiscountPercent: o.discountPercent, lineDiscount: o.discountAmount, net: o.netAmount, periodStart: o.chargeDate, periodEnd: o.chargeDate, explanation: o.explanation })),
      // Usage: one line per rating step (tier band, minimum top-up), so quantity × price is exact on every line.
      ...mu.groups.flatMap((g) =>
        g.steps.map((st, i) => ({
          sourceType: 'usage' as const,
          contractLineId: null,
          oneTimeChargeId: null,
          contractUsageLineId: g.usageLineId,
          usageRecordIds: i === 0 ? g.recordIds : null,
          usageQuantity: i === 0 ? g.measured : null,
          itemId: g.itemId,
          itemCode: g.itemCode,
          whtType: g.whtType,
          unitCode: st.kind === 'minimum_top_up' ? 'C62' : g.unitCode,
          note: [g.note, st.kind === 'minimum_top_up' ? 'minimum charge' : ''].filter(Boolean).join(' · '),
          quantity: st.quantity,
          unitPrice: st.unitPrice,
          fraction: '1',
          gross: st.gross,
          lineDiscountPercent: st.discountPercent,
          lineDiscount: st.discount,
          net: st.net,
          periodStart: g.periodStart,
          periodEnd: g.periodEnd,
          explanation: i === 0 ? `${st.explanation} (${g.recordIds.length} record${g.recordIds.length === 1 ? '' : 's'}${g.lateRecords ? `, ${g.lateRecords} from earlier months` : ''})` : st.explanation,
        })),
      ),
    ];
    const lines: PricedLine[] = [];
    for (const s of sources) {
      // Tax point: the invoice date [Guess, to confirm with the tax adviser]; the decision keeps its evidence.
      const decision = await this.tax.decideFor(customer.id, s.itemId, invoiceDate, ruleSets);
      if (decision.status === 'review_required') groupProblems.push({ severity: 'block', code: 'tax_review', message: `${s.itemCode}: tax review needed (${decision.reasons.join(', ')}): ${decision.message}` });
      const kpdCode = await this.kpdOn(s.itemId, invoiceDate);
      if (!kpdCode && customer.delivery_route === 'mer') groupProblems.push({ severity: 'block', code: 'kpd_missing', message: `${s.itemCode} has no approved KPD code on ${invoiceDate}; Croatian e-invoices need one per line` });
      const name = await this.nameIn(s.itemId, lang, s.itemCode, groupProblems);
      lines.push({
        ...s,
        name,
        decision,
        kpdCode,
        // A line waiting for tax review still needs a category to total; the run is blocked anyway, so 'O' 0 % is never issued.
        category: decision.status === 'decided' ? decision.category : 'O',
        rate: decision.status === 'decided' ? decision.rate : '0',
        exemptionCode: decision.status === 'decided' ? decision.exemptionCode : null,
      });
    }

    const profile = splitProfileOn(customer, invoiceDate);
    const assembled = assembleInvoices(lines, mc.discounts, profile, mc.currency);
    for (const p of assembled.problems) groupProblems.push({ severity: p.code === 'discount_target_ambiguous' ? 'block' : 'warn', code: p.code, message: `${contract.number}: ${p.message}` });

    const groupId = crypto.randomUUID();
    const dueDate = addDays(invoiceDate, customer.payment_terms_days);
    for (const inv of assembled.invoices) {
      const problems = [...groupProblems];
      const legalTexts = [];
      for (const key of [...new Set(inv.lines.flatMap((l) => (l.line.decision.status === 'decided' ? l.line.decision.wordingKeys : [])))]) {
        const text = legalText(key, lang);
        // Spec §4.6 (decided 7 Dec): a missing legal text blocks; it never falls back to English.
        if (!text) problems.push({ severity: 'block', code: 'legal_text_missing', message: `Legal text ${key} has no ${lang} translation` });
        else legalTexts.push({ key, text });
      }
      const periods = inv.lines.map((l) => l.line);
      const row = await trx
        .insertInto('invoice')
        .values({
          tenant_id: tenantId,
          run_id: runId,
          group_id: groupId,
          kind: inv.kind,
          customer_id: customer.id,
          billing_account_id: contract.billing_account_id,
          contract_id: contract.id,
          currency: mc.currency,
          language: lang,
          invoice_date: invoiceDate,
          due_date: dueDate,
          service_period_start: periods.reduce((m, l) => (l.periodStart < m ? l.periodStart : m), periods[0]!.periodStart),
          service_period_end: periods.reduce((m, l) => (l.periodEnd > m ? l.periodEnd : m), periods[0]!.periodEnd),
          contract_number: contract.number,
          po_number: contract.po_number,
          line_net_total: inv.totals.lineNetTotal.toFixed(),
          tax_total: inv.totals.taxTotal.toFixed(),
          grand_total: inv.totals.grandTotal.toFixed(),
          tax_breakdown: JSON.stringify(inv.totals.breakdown.map((b) => ({ category: b.category, rate: b.rate, exemptionCode: b.exemptionCode, taxableAmount: b.taxableAmount.toFixed(), taxAmount: b.taxAmount.toFixed() }))),
          discounts: JSON.stringify(inv.discounts),
          legal_texts: JSON.stringify(legalTexts),
          problems: JSON.stringify(problems),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const inserted = await trx
        .insertInto('invoice_line')
        .values(
          inv.lines.map((a, i) => ({
            tenant_id: tenantId,
            invoice_id: row.id,
            position: i + 1,
            source_type: a.line.sourceType,
            contract_line_id: a.line.contractLineId,
            one_time_charge_id: a.line.oneTimeChargeId,
            item_id: a.line.itemId,
            item_code: a.line.itemCode,
            name: a.line.name,
            note: a.line.note,
            unit_code: a.line.unitCode,
            quantity: a.line.quantity,
            unit_price: a.line.unitPrice,
            fraction: a.line.fraction,
            gross_amount: a.line.gross,
            line_discount_percent: a.line.lineDiscountPercent,
            line_discount_amount: a.line.lineDiscount,
            net_amount: a.line.net,
            invoice_discount: a.invoiceDiscount,
            taxable_amount: a.taxableAmount,
            service_period_start: a.line.periodStart,
            service_period_end: a.line.periodEnd,
            explanation: a.line.explanation,
            wht_type: a.line.whtType,
            vat_category: a.line.decision.status === 'decided' ? a.line.category : null,
            vat_rate: a.line.decision.status === 'decided' ? a.line.rate : null,
            exemption_code: a.line.exemptionCode,
            tax_decision: JSON.stringify(a.line.decision),
            kpd_code: a.line.kpdCode,
            contract_usage_line_id: a.line.contractUsageLineId,
            usage_record_count: a.line.usageRecordIds?.length ?? null,
            usage_quantity: a.line.usageQuantity,
          })),
        )
        .returning(['id', 'position'])
        .execute();
      // Link usage records to the line that bills them (evidence for disputes, spec §4.3); the
      // link becomes final when the invoice is issued.
      for (const [i, a] of inv.lines.entries()) {
        if (!a.line.usageRecordIds?.length) continue;
        const lineId = inserted.find((r) => r.position === i + 1)!.id;
        await trx.updateTable('usage_record').set({ invoice_line_id: lineId }).where('id', 'in', a.line.usageRecordIds).where('billed_at', 'is', null).execute();
      }
    }
    return assembled.invoices.length;
  }

  private async kpdOn(itemId: string, date: string): Promise<string | null> {
    const k = await ctx()
      .trx.selectFrom('kpd_mapping')
      .select('kpd_code')
      .where('item_id', '=', itemId)
      .where('valid_from', '<=', date)
      .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>=', date)]))
      .executeTakeFirst();
    return k?.kpd_code ?? null;
  }

  /** Item name in the invoice language; falls back to English with a warning, blocks if neither exists (spec §4.6). */
  private async nameIn(itemId: string, lang: string, code: string, problems: Problem[]): Promise<string> {
    const rows = await ctx().trx.selectFrom('catalog_item_translation').select(['lang', 'name']).where('item_id', '=', itemId).execute();
    const exact = rows.find((r) => r.lang === lang);
    if (exact) return exact.name;
    const en = rows.find((r) => r.lang === 'en');
    if (en) {
      problems.push({ severity: 'warn', code: 'translation_fallback', message: `${code} has no ${lang} name; the English name is used` });
      return en.name;
    }
    problems.push({ severity: 'block', code: 'translation_missing', message: `${code} has neither a ${lang} nor an English name` });
    return code;
  }
}

/**
 * The split profile in force on a date. A customer stores the current profile and the date it took
 * effect; there are only two profiles, so before that date the other one applied.
 */
export function splitProfileOn(customer: Pick<CustomerRow, 'split_profile' | 'split_profile_from'>, date: string): SplitProfile {
  if (!customer.split_profile_from || customer.split_profile_from <= date) return customer.split_profile;
  return customer.split_profile === 'wht_split' ? 'combined' : 'wht_split';
}
