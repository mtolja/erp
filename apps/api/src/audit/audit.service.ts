import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { ctx } from '../infra/db/context.js';

export interface AuditInput {
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  metadata?: Record<string, unknown>;
}

export interface AuditEventView {
  seq: string;
  occurredAt: Date;
  actorType: string;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  metadata: unknown;
  hash: string;
}

/**
 * Writes to the append-only, hash-chained audit log inside the current tenant transaction,
 * so an audit entry exists exactly when the change it describes commits.
 */
@Injectable()
export class AuditService {
  async record(input: AuditInput): Promise<void> {
    const c = ctx();
    await c.trx
      .insertInto('audit_event')
      .values({
        tenant_id: c.tenantId,
        actor_type: c.actor.type,
        actor_id: c.actor.id,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId ?? null,
        before: input.before === undefined ? null : JSON.stringify(input.before),
        after: input.after === undefined ? null : JSON.stringify(input.after),
        metadata: JSON.stringify(input.metadata ?? {}),
        correlation_id: c.correlationId,
      })
      .execute();
  }

  async history(entityType: string, entityId: string): Promise<AuditEventView[]> {
    const rows = await ctx()
      .trx.selectFrom('audit_event')
      .selectAll()
      .where('entity_type', '=', entityType)
      .where('entity_id', '=', entityId)
      .orderBy('seq')
      .execute();
    return rows.map((r) => ({
      seq: r.seq,
      occurredAt: r.occurred_at,
      actorType: r.actor_type,
      actorId: r.actor_id,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      before: r.before,
      after: r.after,
      metadata: r.metadata,
      hash: r.hash.toString('hex'),
    }));
  }

  /** Returns the first broken sequence number, or null when the chain is intact. */
  async verifyChain(): Promise<string | null> {
    const c = ctx();
    const res = await sql<{ broken: string | null }>`SELECT audit_verify_chain(${c.tenantId}::uuid) AS broken`.execute(c.trx);
    return res.rows[0]?.broken ?? null;
  }
}
