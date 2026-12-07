import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../../infra/config/config.js';
import { ctx } from '../../infra/db/context.js';
import { Database } from '../../infra/db/database.js';

export interface OutboxJob {
  id: string;
  topic: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  /** Including this one. */
  attempts: number;
}

/** Runs `fn` in its own committed transaction in the job's tenant (database work between provider calls). */
export type InTransaction = <T>(fn: () => Promise<T>) => Promise<T>;

export type OutboxHandler = (job: OutboxJob, tx: InTransaction) => Promise<void>;

/** Throw this from a handler when retrying cannot help; the job is parked for a person at once. */
export class PermanentFailure extends Error {}

/** A crashed worker's lease runs out after this, and another worker takes the job. */
const LEASE = '5 minutes';
/** Retries: 30 s, 1, 2, 4 ... minutes, at most an hour apart; parked after this many attempts. */
export const MAX_ATTEMPTS = 12;

export function retryDelayMs(attempts: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);
}

const SYSTEM = { type: 'system', id: null } as const;

/**
 * Works through the transactional outbox (architecture: "no duplicate legal documents").
 * Business code writes an outbox row in the same transaction as its change; this worker picks
 * due rows one at a time, leases them, runs the topic's handler, and marks them done, retries them
 * with growing delays, or parks them ("dead") for a person. Several workers can run at once:
 * `FOR UPDATE SKIP LOCKED` and the lease keep them off each other's rows.
 *
 * Handlers run without an ambient transaction and use `tx` for each database step, so a provider
 * call (MER, SMTP) never happens inside an open transaction and its result is committed right after.
 */
@Injectable()
export class OutboxWorker implements OnApplicationShutdown {
  private readonly log = new Logger(OutboxWorker.name);
  private readonly handlers = new Map<string, OutboxHandler>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(
    private readonly database: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  register(topic: string, handler: OutboxHandler): void {
    if (this.handlers.has(topic)) throw new Error(`Outbox topic ${topic} already has a handler`);
    this.handlers.set(topic, handler);
  }

  /** Start polling (the erp-worker service). */
  start(): void {
    this.stopped = false;
    this.log.log({ msg: 'outbox worker started', topics: [...this.handlers.keys()], pollMs: this.config.WORKER_POLL_MS });
    const tick = async () => {
      if (this.stopped) return;
      try {
        await this.runOnce();
      } catch (e) {
        this.log.error({ msg: 'outbox poll failed', err: e });
      }
      if (!this.stopped) this.timer = setTimeout(() => void tick(), this.config.WORKER_POLL_MS);
    };
    void tick();
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Process every job that is due now; returns how many ran. Tests call this directly. */
  async runOnce(tenantId = this.config.TENANT_ID): Promise<number> {
    if (!tenantId) throw new Error('TENANT_ID is not configured; the worker does not know whose outbox to read');
    if (this.running) return 0;
    this.running = true;
    let count = 0;
    try {
      for (;;) {
        const job = await this.claim(tenantId);
        if (!job) break;
        await this.process(tenantId, job);
        count++;
      }
    } finally {
      this.running = false;
    }
    return count;
  }

  private async claim(tenantId: string): Promise<OutboxJob | null> {
    const topics = [...this.handlers.keys()];
    if (!topics.length) return null;
    return this.database.withTenant(tenantId, SYSTEM, async ({ trx }) => {
      const { rows } = await sql<{ id: string; topic: string; aggregate_type: string; aggregate_id: string; payload: Record<string, unknown>; attempts: number }>`
        UPDATE outbox SET locked_until = now() + ${LEASE}::interval, attempts = attempts + 1
        WHERE id = (
          SELECT id FROM outbox
          WHERE processed_at IS NULL AND dead_at IS NULL AND available_at <= now()
            AND (locked_until IS NULL OR locked_until < now())
            AND topic = ANY(${topics})
          ORDER BY available_at, id
          LIMIT 1
          FOR UPDATE SKIP LOCKED)
        RETURNING id, topic, aggregate_type, aggregate_id, payload, attempts`.execute(trx);
      const r = rows[0];
      return r ? { id: r.id, topic: r.topic, aggregateType: r.aggregate_type, aggregateId: r.aggregate_id, payload: r.payload, attempts: r.attempts } : null;
    });
  }

  private async process(tenantId: string, job: OutboxJob): Promise<void> {
    const correlationId = randomUUID();
    const tx: InTransaction = (fn) => this.database.withTenant(tenantId, SYSTEM, () => fn(), correlationId);
    const started = Date.now();
    try {
      await this.handlers.get(job.topic)!(job, tx);
      await tx(() => this.finish(job.id));
      this.log.log({ msg: 'outbox job done', jobId: job.id, topic: job.topic, aggregateId: job.aggregateId, attempt: job.attempts, ms: Date.now() - started, correlationId });
    } catch (e) {
      const permanent = e instanceof PermanentFailure;
      const dead = permanent || job.attempts >= MAX_ATTEMPTS;
      const message = (e as Error).message ?? String(e);
      await tx(() => this.fail(job, message, dead));
      const entry = { msg: dead ? 'outbox job parked' : 'outbox job will retry', jobId: job.id, topic: job.topic, aggregateId: job.aggregateId, attempt: job.attempts, error: message, retryInMs: dead ? null : retryDelayMs(job.attempts), correlationId };
      if (dead) this.log.error(entry);
      else this.log.warn(entry);
    }
  }

  private async finish(id: string): Promise<void> {
    const { trx } = ctx();
    await trx.updateTable('outbox').set({ processed_at: new Date(), locked_until: null, last_error: null }).where('id', '=', id).execute();
  }

  private async fail(job: OutboxJob, message: string, dead: boolean): Promise<void> {
    const { trx } = ctx();
    await trx
      .updateTable('outbox')
      .set({
        locked_until: null,
        last_error: message.slice(0, 2000),
        available_at: sql<Date>`now() + ${`${retryDelayMs(job.attempts)} milliseconds`}::interval`,
        dead_at: dead ? new Date() : null,
      })
      .where('id', '=', job.id)
      .execute();
  }
}
