import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { NotFoundError } from '../../common/errors.js';
import { AuditService } from '../../audit/audit.service.js';
import { ctx } from '../../infra/db/context.js';

/** Writing outbox jobs, and the parked-job list people use when a job gave up. */
@Injectable()
export class OutboxService {
  constructor(private readonly audit: AuditService) {}

  /** Adds a job in the current transaction, so it exists exactly when the change that caused it commits. */
  async enqueue(topic: string, aggregate: { type: string; id: string }, payload: Record<string, unknown> = {}, delayMs = 0): Promise<void> {
    const c = ctx();
    await c.trx
      .insertInto('outbox')
      .values({ tenant_id: c.tenantId, topic, aggregate_type: aggregate.type, aggregate_id: aggregate.id, payload: JSON.stringify(payload), available_at: sql<Date>`now() + ${`${delayMs} milliseconds`}::interval` })
      .execute();
  }

  /** True if a job for this topic and aggregate is still waiting (not done, not parked). */
  async hasPending(topic: string, aggregateId: string): Promise<boolean> {
    const row = await ctx().trx.selectFrom('outbox').select('id').where('topic', '=', topic).where('aggregate_id', '=', aggregateId).where('processed_at', 'is', null).where('dead_at', 'is', null).executeTakeFirst();
    return Boolean(row);
  }

  async list(filter: { state?: 'pending' | 'dead' | 'done'; aggregateId?: string }) {
    let q = ctx().trx.selectFrom('outbox').select(['id', 'topic', 'aggregate_type', 'aggregate_id', 'attempts', 'available_at', 'processed_at', 'dead_at', 'last_error', 'created_at']).orderBy('id', 'desc').limit(200);
    if (filter.state === 'pending') q = q.where('processed_at', 'is', null).where('dead_at', 'is', null);
    if (filter.state === 'dead') q = q.where('dead_at', 'is not', null).where('processed_at', 'is', null);
    if (filter.state === 'done') q = q.where('processed_at', 'is not', null);
    if (filter.aggregateId) q = q.where('aggregate_id', '=', filter.aggregateId);
    return (await q.execute()).map((r) => ({
      id: r.id,
      topic: r.topic,
      aggregateType: r.aggregate_type,
      aggregateId: r.aggregate_id,
      attempts: r.attempts,
      availableAt: r.available_at,
      processedAt: r.processed_at,
      deadAt: r.dead_at,
      lastError: r.last_error,
      createdAt: r.created_at,
    }));
  }

  /** A person retries a parked job after fixing its cause. */
  async retry(id: string): Promise<void> {
    const { trx } = ctx();
    const row = await trx.selectFrom('outbox').select(['topic', 'aggregate_id', 'dead_at', 'last_error']).where('id', '=', id).where('processed_at', 'is', null).executeTakeFirst();
    if (!row) throw new NotFoundError('Outbox job', id);
    await trx.updateTable('outbox').set({ dead_at: null, attempts: 0, available_at: new Date(), locked_until: null }).where('id', '=', id).execute();
    await this.audit.record({ action: 'outbox.retried', entityType: 'outbox', entityId: null, before: { deadAt: row.dead_at, lastError: row.last_error }, after: { jobId: id, topic: row.topic, aggregateId: row.aggregate_id } });
  }
}
