import { firstDay, lastDay, nextPeriod } from '@erp/domain';
import { sql } from 'kysely';
import { ctx } from '../infra/db/context.js';

/** One finding of the month-end check. `block` stops the close; `warn` needs a note when closing. */
export interface MonthEndCheck {
  code: string;
  severity: 'block' | 'warn';
  title: string;
  /** What to do about it. */
  action: string;
  items: { label: string; detail: string | null; link: string | null }[];
}

/** Documents still waiting for a fiscalization answer this long after sending are worth a look (C2). */
const FISCALIZATION_WAIT_DAYS = 2;

/**
 * The month-end check (gap review C2, C3): everything the Tax Administration must learn through MER
 * for the month has been reported, and nothing MER should carry is stuck. Each check looks at
 * everything up to the end of the month, so an older miss keeps showing until it is fixed.
 */
export async function monthEndChecks(period: string): Promise<MonthEndCheck[]> {
  const { trx } = ctx();
  const end = lastDay(period);
  // The first moment after the month in Zagreb, for timestamp columns.
  const after = sql<Date>`(${firstDay(nextPeriod(period))}::date)::timestamp AT TIME ZONE 'Europe/Zagreb'`;
  const checks: MonthEndCheck[] = [];

  const payments = await trx
    .selectFrom('mer_payment_report as r')
    .innerJoin('payment_allocation as a', 'a.id', 'r.allocation_id')
    .innerJoin('payment as p', 'p.id', 'a.payment_id')
    .innerJoin('invoice as i', 'i.id', 'r.invoice_id')
    .select(['i.id', 'i.number', 'r.state', 'r.error', 'p.received_on'])
    .where('r.state', 'in', ['queued', 'failed'])
    .where('p.received_on', '<=', end)
    .orderBy('p.received_on')
    .execute();
  if (payments.length) {
    checks.push({
      code: 'mer_payments_unreported',
      severity: 'block',
      title: `${payments.length} payment(s) of e-invoices not reported to MER`,
      action: 'Payments of Croatian e-invoices are reported through MER (eReporting). Fix the cause shown and let the report go through, or ask MER.',
      items: payments.map((p) => ({ label: p.number ?? p.id, detail: `paid ${p.received_on} · ${p.state}${p.error ? ': ' + p.error : ''}`, link: `/invoices/${p.id}` })),
    });
  }

  const rejections = await trx
    .selectFrom('supplier_invoice')
    .select(['id', 'number', 'sender_name', 'rejection_report', 'rejection_report_due', 'rejection_report_error'])
    .where('rejection_report', 'in', ['queued', 'failed'])
    .where('rejected_at', '<', after)
    .orderBy('rejected_at')
    .execute();
  if (rejections.length) {
    checks.push({
      code: 'rejections_unreported',
      severity: 'block',
      title: `${rejections.length} rejected e-invoice(s) not reported to the Tax Administration`,
      action: 'A rejection must be reported through MER by the 20th of the following month. Open the invoice and send the report again.',
      items: rejections.map((r) => ({ label: `${r.sender_name ?? ''} ${r.number ?? ''}`.trim(), detail: `due ${r.rejection_report_due} · ${r.rejection_report}${r.rejection_report_error ? ': ' + r.rejection_report_error : ''}`, link: `/ap/${r.id}` })),
    });
  }

  const merDocs = await trx
    .selectFrom('mer_document as m')
    .innerJoin('invoice as i', 'i.id', 'm.invoice_id')
    .select(['i.id', 'i.number', 'i.invoice_date', 'm.state', 'm.fiscalization_status', 'm.fiscalization_error', 'm.last_error', 'm.sent_at'])
    .where('i.status', '=', 'issued')
    .where('i.invoice_date', '<=', end)
    .where((eb) => eb.or([eb('m.state', 'not in', ['sent', 'delivered', 'ereporting']), eb('m.fiscalization_status', '=', 'unsuccessful'), eb('m.fiscalization_status', 'is', null), eb('m.fiscalization_status', '=', 'waiting')]))
    .orderBy('i.invoice_date')
    .execute();
  const stuck = merDocs.filter((m) => !['sent', 'delivered', 'ereporting'].includes(m.state) || m.fiscalization_status === 'unsuccessful');
  if (stuck.length) {
    checks.push({
      code: 'mer_not_fiscalized',
      severity: 'block',
      title: `${stuck.length} issued e-invoice(s) not sent or not fiscalized through MER`,
      action: 'We stay legally responsible even when MER fiscalizes. Open each invoice in MER izlaz, fix the problem and send it again.',
      items: stuck.map((m) => ({ label: m.number ?? m.id, detail: `${m.invoice_date} · ${m.state}${m.fiscalization_status === 'unsuccessful' ? ' · fiscalization failed' : ''}${m.fiscalization_error ?? m.last_error ? ': ' + (m.fiscalization_error ?? m.last_error) : ''}`, link: `/invoices/${m.id}` })),
    });
  }
  const cutoff = Date.now() - FISCALIZATION_WAIT_DAYS * 86_400_000;
  const waiting = merDocs.filter((m) => !stuck.includes(m) && m.sent_at && m.sent_at.getTime() < cutoff);
  if (waiting.length) {
    checks.push({
      code: 'mer_fiscalization_unconfirmed',
      severity: 'warn',
      title: `${waiting.length} e-invoice(s) without a fiscalization answer after ${FISCALIZATION_WAIT_DAYS} days`,
      action: 'MER has the invoice but has not confirmed fiscalization. Check its status in MER; ask MER if it stays open.',
      items: waiting.map((m) => ({ label: m.number ?? m.id, detail: `sent ${m.sent_at!.toISOString().slice(0, 10)} · ${m.fiscalization_status ?? 'no answer'}`, link: `/invoices/${m.id}` })),
    });
  }

  const undecided = await trx
    .selectFrom('supplier_invoice')
    .select(['id', 'number', 'sender_name', 'received_at'])
    .where('source', '=', 'mer')
    .where('state', 'in', ['draft', 'received'])
    .where('received_at', '<', after)
    .orderBy('received_at')
    .execute();
  if (undecided.length) {
    checks.push({
      code: 'supplier_einvoices_undecided',
      severity: 'warn',
      title: `${undecided.length} received e-invoice(s) neither approved nor rejected`,
      action: 'If any of them is wrong, reject it soon: a rejection must reach the Tax Administration by the 20th of the following month.',
      items: undecided.map((u) => ({ label: `${u.sender_name ?? ''} ${u.number ?? ''}`.trim(), detail: `received ${u.received_at.toISOString().slice(0, 10)}`, link: `/ap/${u.id}` })),
    });
  }

  const pkg = await trx.selectFrom('bookkeeper_package').select(['version', 'state']).where('period', '=', firstDay(period)).where('state', '=', 'sent').executeTakeFirst();
  if (!pkg) {
    checks.push({
      code: 'bookkeeper_package_not_sent',
      severity: 'warn',
      title: 'The bookkeeper package for this month has not been sent',
      action: 'Prepare and send it under Knjigovođa: it carries the invoices MER does not.',
      items: [],
    });
  }
  return checks;
}
