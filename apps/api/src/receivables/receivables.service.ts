import { Injectable } from '@nestjs/common';
import { agingBucket, AGING_BUCKETS, daysPastDue, dec, type AgingBucket } from '@erp/domain';
import { sql } from 'kysely';
import { NotFoundError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';

export interface InvoiceBalance {
  invoiceId: string;
  number: string;
  customerId: string;
  customerName: string;
  invoiceDate: string;
  dueDate: string;
  currency: string;
  /** Face amount of the invoice. */
  invoiced: string;
  /** Storno and credit notes issued against it (zero or negative). */
  corrected: string;
  /** Payments and approved write-offs allocated to it. */
  settled: string;
  open: string;
  daysPastDue: number;
  bucket: AgingBucket;
  whtClaim: { id: string; amount: string; status: string } | null;
  delivery: string | null;
}

/**
 * Open balances, aging and the overdue worklist (spec §6). The open balance of an invoice as of a
 * date = face amount + corrections issued by then (negative) − payments received by then and
 * write-offs approved by then, ignoring allocations reversed by then. Storno and credit notes have
 * no balance of their own: they reduce the invoice they correct.
 */
@Injectable()
export class ReceivablesService {
  async balances(filter: { asOf: string; customerId?: string; invoiceId?: string; onlyOpen?: boolean }): Promise<InvoiceBalance[]> {
    const { trx } = ctx();
    const asOf = filter.asOf;
    const { rows } = await sql<{
      id: string;
      number: string;
      customer_id: string;
      legal_name: string;
      invoice_date: string;
      due_date: string;
      currency: string;
      grand_total: string;
      corrected: string;
      settled: string;
      claim_id: string | null;
      claim_amount: string | null;
      claim_status: string | null;
      delivery: string | null;
    }>`
      SELECT i.id, i.number, i.customer_id, c.legal_name, i.invoice_date::text, i.due_date::text, i.currency, i.grand_total::text,
        COALESCE((SELECT sum(k.grand_total) FROM invoice k
                  WHERE k.corrects_invoice_id = i.id AND k.status = 'issued' AND k.invoice_date <= ${asOf}::date), 0)::text AS corrected,
        COALESCE((SELECT sum(a.amount) FROM payment_allocation a LEFT JOIN payment p ON p.id = a.payment_id
                  WHERE a.invoice_id = i.id
                    AND (a.reversed_at IS NULL OR (a.reversed_at AT TIME ZONE 'Europe/Zagreb')::date > ${asOf}::date)
                    AND (CASE WHEN a.kind = 'payment' THEN p.received_on ELSE (a.created_at AT TIME ZONE 'Europe/Zagreb')::date END) <= ${asOf}::date), 0)::text AS settled,
        w.id AS claim_id, w.amount::text AS claim_amount, w.status AS claim_status,
        COALESCE(m.state, (SELECT d.state FROM delivery_attempt d WHERE d.invoice_id = i.id ORDER BY d.created_at DESC LIMIT 1)) AS delivery
      FROM invoice i
      JOIN customer c ON c.id = i.customer_id
      LEFT JOIN wht_claim w ON w.invoice_id = i.id AND w.status IN ('claimed', 'disputed')
      LEFT JOIN mer_document m ON m.invoice_id = i.id
      WHERE i.status = 'issued' AND i.document_type = 'invoice' AND i.invoice_date <= ${asOf}::date
        AND (${filter.customerId ?? null}::uuid IS NULL OR i.customer_id = ${filter.customerId ?? null}::uuid)
        AND (${filter.invoiceId ?? null}::uuid IS NULL OR i.id = ${filter.invoiceId ?? null}::uuid)
      ORDER BY i.due_date, i.seq`.execute(trx);

    const out = rows.map((r) => {
      const open = dec(r.grand_total).plus(dec(r.corrected)).minus(dec(r.settled));
      const overdue = open.greaterThan(0);
      return {
        invoiceId: r.id,
        number: r.number,
        customerId: r.customer_id,
        customerName: r.legal_name,
        invoiceDate: r.invoice_date,
        dueDate: r.due_date,
        currency: r.currency,
        invoiced: dec(r.grand_total).toFixed(2),
        corrected: dec(r.corrected).toFixed(2),
        settled: dec(r.settled).toFixed(2),
        open: open.toFixed(2),
        daysPastDue: overdue ? Math.max(0, daysPastDue(r.due_date, asOf)) : 0,
        bucket: overdue ? agingBucket(r.due_date, asOf) : ('not_due' as AgingBucket),
        whtClaim: r.claim_id ? { id: r.claim_id, amount: dec(r.claim_amount!).toFixed(2), status: r.claim_status! } : null,
        delivery: r.delivery,
      };
    });
    return filter.onlyOpen ? out.filter((b) => !dec(b.open).isZero()) : out;
  }

  /** The current open balance of one invoice (for allocation checks). */
  async balance(invoiceId: string, asOf = zagrebToday()): Promise<InvoiceBalance> {
    const [b] = await this.balances({ asOf, invoiceId });
    if (!b) throw new NotFoundError('Issued invoice', invoiceId);
    return b;
  }

  /**
   * Receivables summary per currency: open, overdue (count, amount, share), due in the next 7 and
   * 30 days, and the aging buckets. Open WHT gross-up claims are counted and shown separately,
   * because they are not ordinary late payment.
   */
  async summary(filter: { asOf: string; customerId?: string }) {
    const open = await this.balances({ ...filter, onlyOpen: true });
    const byCurrency = new Map<string, ReturnType<typeof emptySummary>>();
    for (const b of open) {
      const s = byCurrency.get(b.currency) ?? emptySummary(b.currency);
      const amount = dec(b.open);
      s.open = dec(s.open).plus(amount).toFixed(2);
      s.invoices++;
      s.buckets[b.bucket] = dec(s.buckets[b.bucket]).plus(amount).toFixed(2);
      if (b.bucket !== 'not_due' && amount.greaterThan(0)) {
        s.overdue = dec(s.overdue).plus(amount).toFixed(2);
        s.overdueInvoices++;
      }
      const daysToDue = -daysPastDue(b.dueDate, filter.asOf);
      if (amount.greaterThan(0) && daysToDue >= 0 && daysToDue <= 7) s.dueNext7 = dec(s.dueNext7).plus(amount).toFixed(2);
      if (amount.greaterThan(0) && daysToDue >= 0 && daysToDue <= 30) s.dueNext30 = dec(s.dueNext30).plus(amount).toFixed(2);
      if (b.whtClaim) s.whtClaims = dec(s.whtClaims).plus(dec(b.whtClaim.amount)).toFixed(2);
      byCurrency.set(b.currency, s);
    }
    for (const s of byCurrency.values()) s.overdueShare = dec(s.open).isZero() ? '0.0' : dec(s.overdue).dividedBy(dec(s.open)).times(100).toFixed(1);
    return { asOf: filter.asOf, currencies: [...byCurrency.values()], invoices: open };
  }
}

function emptySummary(currency: string) {
  return {
    currency,
    open: '0.00',
    invoices: 0,
    overdue: '0.00',
    overdueInvoices: 0,
    overdueShare: '0.0',
    dueNext7: '0.00',
    dueNext30: '0.00',
    whtClaims: '0.00',
    buckets: Object.fromEntries(AGING_BUCKETS.map((b) => [b, '0.00'])) as Record<AgingBucket, string>,
  };
}

/** Today in Croatia, yyyy-mm-dd. */
export function zagrebToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb' }).format(now);
}
