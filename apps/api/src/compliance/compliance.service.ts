import { Injectable } from '@nestjs/common';
import { firstDay, isPeriod, KNOWN_DATES, lastDay, monthlyDeadlines, periodsBetween, previousPeriod, type DeadlineKey } from '@erp/domain';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx, userId } from '../infra/db/context.js';
import { zagrebToday } from '../receivables/receivables.service.js';
import { monthEndChecks, type MonthEndCheck } from './month-end-checks.js';

export interface CalendarItem {
  /** `deadline:<key>:<period>` for computed monthly deadlines, `event:<id>` for stored dates. */
  id: string;
  kind: 'deadline' | 'event';
  key: string | null;
  period: string | null;
  due: string;
  category: string;
  titleHr: string;
  titleEn: string;
  note: string | null;
  /** done: finished here; open: still to do; external: done outside the platform (the bookkeeper files the VAT return). */
  status: 'done' | 'open' | 'external';
  overdue: boolean;
  doneAt: Date | null;
  link: string | null;
}

export interface PeriodStatus {
  period: string;
  ended: boolean;
  checks: MonthEndCheck[];
  canClose: boolean;
  close: { state: 'closed' | 'reopened'; note: string | null; closedBy: string; closedAt: Date; reopenedAt: Date | null; reopenReason: string | null; checks: MonthEndCheck[] } | null;
}

export interface EventInput {
  titleHr: string;
  titleEn: string;
  category: 'regulatory' | 'tax' | 'mer' | 'internal';
  dueOn: string;
  note: string | null;
}

/**
 * The compliance calendar and the monthly close (gap review C3: "a compliance calendar with a
 * month-end check ... blocking the month close until resolved").
 */
@Injectable()
export class ComplianceService {
  constructor(private readonly audit: AuditService) {}

  // ------------------------------------------------------------------ month-end

  async status(period: string): Promise<PeriodStatus> {
    assertPeriod(period);
    const checks = await monthEndChecks(period);
    const row = await ctx().trx.selectFrom('period_close as c').innerJoin('app_user as u', 'u.id', 'c.closed_by').select(['c.state', 'c.note', 'c.closed_at', 'c.reopened_at', 'c.reopen_reason', 'c.checks', 'u.display_name']).where('c.period', '=', firstDay(period)).executeTakeFirst();
    const ended = lastDay(period) < zagrebToday();
    return {
      period,
      ended,
      checks,
      canClose: ended && !checks.some((c) => c.severity === 'block') && row?.state !== 'closed',
      close: row ? { state: row.state, note: row.note, closedBy: row.display_name, closedAt: row.closed_at, reopenedAt: row.reopened_at, reopenReason: row.reopen_reason, checks: row.checks as MonthEndCheck[] } : null,
    };
  }

  /**
   * Closes a month: an attestation that the month-end check passed, kept with the evidence.
   * Warnings may remain, but whoever closes says why in the note.
   */
  async close(period: string, note: string | null): Promise<PeriodStatus> {
    assertPeriod(period);
    const c = ctx();
    if (lastDay(period) >= zagrebToday()) throw new ConflictError(`${period} has not ended yet`, 'period_not_ended');
    const existing = await c.trx.selectFrom('period_close').select(['id', 'state']).where('period', '=', firstDay(period)).forUpdate().executeTakeFirst();
    if (existing?.state === 'closed') throw new ConflictError(`${period} is already closed`, 'already_closed');
    const checks = await monthEndChecks(period);
    const blocking = checks.filter((x) => x.severity === 'block');
    if (blocking.length) throw new ValidationError('The month cannot be closed yet: ' + blocking.map((b) => b.title).join('; '), blocking.map((b) => ({ path: b.code, message: b.action })), 'checks_failed');
    if (checks.length && !note) throw new ValidationError('Some checks show warnings; add a note saying why the month can still be closed', undefined, 'note_required');
    const values = { state: 'closed' as const, checks: JSON.stringify(checks), note, closed_by: userId()!, closed_at: new Date(), reopened_by: null, reopened_at: null, reopen_reason: null };
    if (existing) await c.trx.updateTable('period_close').set(values).where('id', '=', existing.id).execute();
    else await c.trx.insertInto('period_close').values({ tenant_id: c.tenantId, period: firstDay(period), ...values }).execute();
    await this.audit.record({ action: 'period.closed', entityType: 'period', entityId: null, after: { period, warnings: checks.map((x) => x.code), note } });
    return this.status(period);
  }

  /** Reopens a closed month (org owner only), e.g. when a correction to it is found. */
  async reopen(period: string, reason: string): Promise<PeriodStatus> {
    assertPeriod(period);
    const row = await ctx().trx.selectFrom('period_close').select(['id', 'state']).where('period', '=', firstDay(period)).forUpdate().executeTakeFirst();
    if (row?.state !== 'closed') throw new ConflictError(`${period} is not closed`, 'not_closed');
    await ctx().trx.updateTable('period_close').set({ state: 'reopened', reopened_by: userId(), reopened_at: new Date(), reopen_reason: reason }).where('id', '=', row.id).execute();
    await this.audit.record({ action: 'period.reopened', entityType: 'period', entityId: null, after: { period, reason } });
    return this.status(period);
  }

  // ------------------------------------------------------------------ calendar

  /** Deadlines and dates due in the months `from`..`to`, plus anything earlier still open. */
  async calendar(from: string, to: string): Promise<CalendarItem[]> {
    assertPeriod(from);
    assertPeriod(to);
    if (from > to) throw new ValidationError('"from" must not be after "to"', undefined, 'bad_range');
    await this.ensureKnownDates();
    const { trx } = ctx();
    const today = zagrebToday();
    // Deadlines due in month M belong to month M-1.
    const periods = periodsBetween(previousPeriod(from), previousPeriod(to));
    const [closes, packages] = await Promise.all([
      trx.selectFrom('period_close').select(['period', 'closed_at']).where('state', '=', 'closed').where('period', 'in', periods.map(firstDay)).execute(),
      trx.selectFrom('bookkeeper_package').select(['period', 'sent_at']).where('state', '=', 'sent').where('period', 'in', periods.map(firstDay)).execute(),
    ]);
    const closedAt = new Map(closes.map((c) => [c.period.slice(0, 7), c.closed_at]));
    const sentAt = new Map(packages.map((p) => [p.period.slice(0, 7), p.sent_at]));
    const doneAt = (key: DeadlineKey, period: string): Date | null | undefined => {
      if (key === 'bookkeeper_package') return sentAt.get(period) ?? null;
      // The close requires every MER report to have gone through, so a closed month settles both.
      if (key === 'month_close' || key === 'mer_reports') return closedAt.get(period) ?? null;
      return undefined;
    };
    const items: CalendarItem[] = periods.flatMap((p) =>
      monthlyDeadlines(p).map((d) => {
        const done = doneAt(d.key, p);
        const status = done === undefined ? 'external' : done ? 'done' : 'open';
        return {
          id: `deadline:${d.key}:${p}`,
          kind: 'deadline' as const,
          key: d.key,
          period: p,
          due: d.due,
          category: d.category,
          titleHr: d.titleHr,
          titleEn: d.titleEn,
          note: d.basis,
          status,
          overdue: status === 'open' && d.due < today,
          doneAt: done ?? null,
          link: d.key === 'bookkeeper_package' ? `/compliance?tab=bookkeeper&period=${p}` : `/compliance?tab=close&period=${p}`,
        };
      }),
    );
    const events = await trx
      .selectFrom('compliance_event')
      .selectAll()
      .where((eb) => eb.or([eb.and([eb('due_on', '>=', firstDay(from)), eb('due_on', '<=', lastDay(to))]), eb.and([eb('due_on', '<', firstDay(from)), eb('done_at', 'is', null)])]))
      .execute();
    for (const e of events) {
      items.push({ id: `event:${e.id}`, kind: 'event', key: e.key, period: null, due: e.due_on, category: e.category, titleHr: e.title_hr, titleEn: e.title_en, note: e.done_note ? `${e.note ?? ''}\nDone: ${e.done_note}`.trim() : e.note, status: e.done_at ? 'done' : 'open', overdue: !e.done_at && e.due_on < today, doneAt: e.done_at, link: null });
    }
    return items.sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
  }

  async addEvent(input: EventInput): Promise<{ id: string }> {
    const c = ctx();
    const row = await c.trx.insertInto('compliance_event').values({ tenant_id: c.tenantId, title_hr: input.titleHr, title_en: input.titleEn, category: input.category, due_on: input.dueOn, note: input.note, created_by: userId() }).returning('id').executeTakeFirstOrThrow();
    await this.audit.record({ action: 'compliance_event.added', entityType: 'compliance_event', entityId: row.id, after: input });
    return row;
  }

  async markEventDone(id: string, note: string | null): Promise<void> {
    const e = await ctx().trx.selectFrom('compliance_event').select(['id', 'done_at']).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!e) throw new NotFoundError('Calendar item', id);
    if (e.done_at) throw new ConflictError('This item is already done', 'already_done');
    await ctx().trx.updateTable('compliance_event').set({ done_at: new Date(), done_by: userId(), done_note: note }).where('id', '=', id).execute();
    await this.audit.record({ action: 'compliance_event.done', entityType: 'compliance_event', entityId: id, after: { note } });
  }

  /** Adds the regulatory dates the platform knows about that this tenant does not have yet. */
  private async ensureKnownDates(): Promise<void> {
    const c = ctx();
    const have = new Set((await c.trx.selectFrom('compliance_event').select('key').where('key', 'is not', null).execute()).map((r) => r.key));
    const missing = KNOWN_DATES.filter((k) => !have.has(k.key));
    if (!missing.length) return;
    await c.trx
      .insertInto('compliance_event')
      .values(missing.map((k) => ({ tenant_id: c.tenantId, key: k.key, title_hr: k.titleHr, title_en: k.titleEn, category: k.category, due_on: k.dueOn, note: k.note })))
      .execute();
  }
}

function assertPeriod(p: string): void {
  if (!isPeriod(p)) throw new ValidationError(`Not a month: ${p} (use yyyy-mm)`, undefined, 'bad_period');
}
