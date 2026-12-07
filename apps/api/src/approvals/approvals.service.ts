import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../common/errors.js';
import { ctx } from '../infra/db/context.js';
import type { ApprovalStatus } from '../infra/db/schema.js';

export interface ApprovalHandler<P = Record<string, unknown>> {
  /** Roles allowed to approve this kind of change. */
  approverRoles: readonly string[];
  /** Validate the payload when the request is made, so bad proposals fail early. */
  validate?(payload: P): Promise<void> | void;
  /** Apply the approved change inside the approval transaction. */
  apply(payload: P, request: ApprovalRequestView): Promise<void>;
  /** Optional: undo side effects of the request when it is rejected or cancelled (e.g. unlock an invoice run). */
  onClosed?(payload: P, request: ApprovalRequestView, outcome: 'rejected' | 'cancelled'): Promise<void>;
}

export interface ApprovalRequestView {
  id: string;
  kind: string;
  entityType: string;
  entityId: string | null;
  payload: Record<string, unknown>;
  currentValue: Record<string, unknown> | null;
  reason: string;
  status: ApprovalStatus;
  requestedBy: string;
  requestedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
}

export interface NewApprovalRequest {
  kind: string;
  entityType: string;
  entityId?: string | null;
  payload: Record<string, unknown>;
  currentValue?: Record<string, unknown> | null;
  reason: string;
}

/**
 * Generic maker-checker. A high-impact change is stored as a proposal and applied only when a
 * different user with an approver role approves it (spec §3; gap review C5, C6, M13).
 * The database also refuses self-approval and edits to decided requests.
 */
@Injectable()
export class ApprovalsService {
  private readonly handlers = new Map<string, ApprovalHandler>();

  constructor(private readonly audit: AuditService) {}

  register<P extends Record<string, unknown>>(kind: string, handler: ApprovalHandler<P>): void {
    if (this.handlers.has(kind)) throw new Error(`Approval handler already registered for ${kind}`);
    this.handlers.set(kind, handler as unknown as ApprovalHandler);
  }

  private handler(kind: string): ApprovalHandler {
    const h = this.handlers.get(kind);
    if (!h) throw new ValidationError(`Unknown approval kind: ${kind}`);
    return h;
  }

  private requireUser(): { id: string; roles: readonly string[] } {
    const { actor } = ctx();
    if (actor.type !== 'user') throw new ForbiddenError('Only signed-in users can request or decide approvals');
    return actor;
  }

  async request(input: NewApprovalRequest): Promise<ApprovalRequestView> {
    const user = this.requireUser();
    const h = this.handler(input.kind);
    await h.validate?.(input.payload);
    const c = ctx();
    const pending = await c.trx
      .selectFrom('approval_request')
      .select('id')
      .where('kind', '=', input.kind)
      .where('entity_type', '=', input.entityType)
      .where('status', '=', 'pending')
      .$call((q) => (input.entityId ? q.where('entity_id', '=', input.entityId) : q.where('entity_id', 'is', null)))
      .executeTakeFirst();
    if (pending) throw new ConflictError('A change to this record is already waiting for approval', 'approval_pending', { approvalId: pending.id });
    const row = await c.trx
      .insertInto('approval_request')
      .values({
        tenant_id: c.tenantId,
        kind: input.kind,
        entity_type: input.entityType,
        entity_id: input.entityId ?? null,
        payload: JSON.stringify(input.payload),
        current_value: input.currentValue ? JSON.stringify(input.currentValue) : null,
        reason: input.reason,
        requested_by: user.id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.audit.record({
      action: 'approval.requested',
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      before: input.currentValue ?? null,
      after: input.payload,
      metadata: { approvalId: row.id, kind: input.kind, reason: input.reason },
    });
    return toView(row);
  }

  async approve(id: string, note?: string): Promise<ApprovalRequestView> {
    const user = this.requireUser();
    const req = await this.lockPending(id);
    if (req.requestedBy === user.id) throw new ForbiddenError('You cannot approve a change you requested', 'self_approval');
    const h = this.handler(req.kind);
    if (!h.approverRoles.some((r) => user.roles.includes(r))) {
      throw new ForbiddenError(`Approving ${req.kind} needs one of: ${h.approverRoles.join(', ')}`, 'missing_approver_role');
    }
    await h.apply(req.payload, req);
    return this.decide(req, 'approved', note);
  }

  async reject(id: string, note: string): Promise<ApprovalRequestView> {
    const user = this.requireUser();
    if (!note?.trim()) throw new ValidationError('A rejection needs a note');
    const req = await this.lockPending(id);
    if (req.requestedBy === user.id) throw new ForbiddenError('Cancel your own request instead of rejecting it', 'self_approval');
    const h = this.handler(req.kind);
    if (!h.approverRoles.some((r) => user.roles.includes(r))) throw new ForbiddenError('Missing approver role', 'missing_approver_role');
    await h.onClosed?.(req.payload, req, 'rejected');
    return this.decide(req, 'rejected', note);
  }

  async cancel(id: string): Promise<ApprovalRequestView> {
    const user = this.requireUser();
    const req = await this.lockPending(id);
    if (req.requestedBy !== user.id) throw new ForbiddenError('Only the requester can cancel a request');
    await this.handler(req.kind).onClosed?.(req.payload, req, 'cancelled');
    return this.decide(req, 'cancelled');
  }

  async get(id: string): Promise<ApprovalRequestView> {
    const row = await ctx().trx.selectFrom('approval_request').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw new NotFoundError('Approval request', id);
    return toView(row);
  }

  async list(status?: ApprovalStatus): Promise<ApprovalRequestView[]> {
    const rows = await ctx()
      .trx.selectFrom('approval_request')
      .selectAll()
      .$call((q) => (status ? q.where('status', '=', status) : q))
      .orderBy('requested_at', 'desc')
      .limit(500)
      .execute();
    return rows.map(toView);
  }

  private async lockPending(id: string): Promise<ApprovalRequestView> {
    const row = await ctx().trx.selectFrom('approval_request').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!row) throw new NotFoundError('Approval request', id);
    if (row.status !== 'pending') throw new ConflictError(`Approval request is already ${row.status}`, 'approval_decided');
    return toView(row);
  }

  private async decide(req: ApprovalRequestView, status: Exclude<ApprovalStatus, 'pending'>, note?: string): Promise<ApprovalRequestView> {
    const user = this.requireUser();
    const row = await ctx()
      .trx.updateTable('approval_request')
      .set({ status, decided_by: user.id, decided_at: new Date(), decision_note: note ?? null })
      .where('id', '=', req.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.audit.record({
      action: `approval.${status}`,
      entityType: req.entityType,
      entityId: req.entityId,
      before: req.currentValue,
      after: req.payload,
      metadata: { approvalId: req.id, kind: req.kind, note: note ?? null },
    });
    return toView(row);
  }
}

function toView(r: {
  id: string;
  kind: string;
  entity_type: string;
  entity_id: string | null;
  payload: Record<string, unknown>;
  current_value: Record<string, unknown> | null;
  reason: string;
  status: ApprovalStatus;
  requested_by: string;
  requested_at: Date;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
}): ApprovalRequestView {
  return {
    id: r.id,
    kind: r.kind,
    entityType: r.entity_type,
    entityId: r.entity_id,
    payload: r.payload,
    currentValue: r.current_value,
    reason: r.reason,
    status: r.status,
    requestedBy: r.requested_by,
    requestedAt: r.requested_at,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
  };
}
