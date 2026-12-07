import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { Database } from '../../src/infra/db/database.js';
import { migrate } from '../../src/infra/db/migrator.js';
import type { Actor } from '../../src/infra/db/context.js';

/** Owner connection (runs migrations, seeds across tenants). */
export const OWNER_URL = process.env.TEST_DATABASE_URL ?? 'postgres://erp_owner:erp@localhost:5432/erp_test';

/** Application connection as erp_app, so row-level security applies exactly as in production. */
export const APP_URL = process.env.TEST_APP_DATABASE_URL ?? (() => {
  const u = new URL(OWNER_URL);
  u.username = 'erp_app';
  u.password = 'erp_app';
  return u.toString();
})();

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

export async function ownerQuery<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: OWNER_URL });
  await client.connect();
  try {
    return (await client.query<T>(text, params)).rows;
  } finally {
    await client.end();
  }
}

/** Drop everything and migrate from scratch. */
export async function resetDatabase(): Promise<void> {
  await ownerQuery(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app') THEN
      CREATE ROLE erp_app LOGIN PASSWORD 'erp_app';
    END IF; END $$;`);
  await ownerQuery('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await migrate(OWNER_URL, MIGRATIONS_DIR, () => undefined);
}

export interface SeededTenant {
  tenantId: string;
  legalEntityId: string;
  users: Record<string, string>;
}

/** A tenant with a Croatian legal entity and users named by role, e.g. users.billing_admin. */
export async function seedTenant(name = 'Test d.o.o.', roles: string[] = ['org_owner', 'billing_admin', 'finance_approver', 'billing_operator']): Promise<SeededTenant> {
  const [t] = await ownerQuery<{ id: string }>('INSERT INTO tenant (name) VALUES ($1) RETURNING id', [name]);
  const tenantId = t!.id;
  const oib = String(Math.floor(Math.random() * 1e11)).padStart(11, '0');
  const [le] = await ownerQuery<{ id: string }>(
    `INSERT INTO legal_entity (tenant_id, name, oib, vat_id, street, postal_code, city, country)
     VALUES ($1, $2, $3, $4, 'Ilica 1', '10000', 'Zagreb', 'HR') RETURNING id`,
    [tenantId, name, oib, `HR${oib}`],
  );
  const users: Record<string, string> = {};
  for (const role of roles) {
    const [u] = await ownerQuery<{ id: string }>(
      `INSERT INTO app_user (tenant_id, entra_oid, email, display_name) VALUES ($1, $2, $3, $4) RETURNING id`,
      [tenantId, `oid-${role}-${tenantId}`, `${role}@${tenantId}.test`, role],
    );
    users[role] = u!.id;
  }
  return { tenantId, legalEntityId: le!.id, users };
}

export function appDatabase(): Database {
  return new Database({ connectionString: APP_URL, max: 5 });
}

export function userActor(id: string, roles: string[]): Actor {
  return { type: 'user', id, roles };
}
