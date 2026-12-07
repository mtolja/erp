import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { runInContext, type Actor, type RequestContext } from './context.js';
import type { DB } from './schema.js';

// Return numeric and bigint columns as strings: amounts must never pass through a JS number.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => v);
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => v);
// Business dates stay plain 'YYYY-MM-DD' strings, free of time-zone shifts.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

export interface DatabaseOptions {
  connectionString: string;
  max?: number;
}

export class Database {
  readonly db: Kysely<DB>;
  private readonly pool: pg.Pool;

  constructor(opts: DatabaseOptions) {
    this.pool = new pg.Pool({ connectionString: opts.connectionString, max: opts.max ?? 10 });
    this.db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: this.pool }) });
  }

  /**
   * Run `fn` in one transaction scoped to a tenant. Row-level security sees `app.tenant_id`;
   * audit triggers and services see the actor. Everything the request does commits or rolls back together.
   */
  async withTenant<T>(
    tenantId: string,
    actor: Actor,
    fn: (ctx: RequestContext) => Promise<T>,
    correlationId: string = randomUUID(),
  ): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT set_config('app.tenant_id', ${tenantId}, true), set_config('app.user_id', ${actor.type === 'user' ? actor.id : ''}, true)`.execute(trx);
      const context: RequestContext = { tenantId, actor, correlationId, trx };
      return runInContext(context, () => fn(context));
    });
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }
}
