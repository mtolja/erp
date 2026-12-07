import { AsyncLocalStorage } from 'node:async_hooks';
import type { Transaction } from 'kysely';
import type { DB } from './schema.js';

export type Actor =
  | { type: 'user'; id: string; roles: readonly string[] }
  | { type: 'api_client'; id: string }
  | { type: 'system'; id: null };

export interface RequestContext {
  tenantId: string;
  actor: Actor;
  correlationId: string;
  trx: Transaction<DB>;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runInContext<T>(ctx: RequestContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(ctx, fn);
}

/** The current tenant transaction. Throws outside a tenant scope, so no query can run unscoped by accident. */
export function ctx(): RequestContext {
  const c = storage.getStore();
  if (!c) throw new Error('No tenant context: wrap the call in Database.withTenant()');
  return c;
}

export function maybeCtx(): RequestContext | undefined {
  return storage.getStore();
}

/** The signed-in user of the current context, or null for the system and API clients. */
export function userId(): string | null {
  const c = ctx();
  return c.actor.type === 'user' ? c.actor.id : null;
}
