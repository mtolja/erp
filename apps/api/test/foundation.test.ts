import { mkdtemp, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../src/audit/audit.service.js';
import { ApprovalsService } from '../src/approvals/approvals.service.js';
import { migrate } from '../src/infra/db/migrator.js';
import type { Database } from '../src/infra/db/database.js';
import { appDatabase, MIGRATIONS_DIR, OWNER_URL, ownerQuery, resetDatabase, seedTenant, userActor, type SeededTenant } from './helpers/db.js';

let db: Database;
let a: SeededTenant;
let b: SeededTenant;
const audit = new AuditService();

beforeAll(async () => {
  await resetDatabase();
  a = await seedTenant('Alpha d.o.o.');
  b = await seedTenant('Beta d.o.o.');
  db = appDatabase();
});

afterAll(async () => {
  await db?.close();
});

describe('migrations', () => {
  it('are idempotent', async () => {
    expect(await migrate(OWNER_URL, MIGRATIONS_DIR, () => undefined)).toBe(0);
  });

  it('refuse a migration whose content changed after it was applied', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mig-'));
    await copyFile(path.join(MIGRATIONS_DIR, '0001_foundation.sql'), path.join(dir, '0001_foundation.sql'));
    await writeFile(path.join(dir, '0001_foundation.sql'), '-- edited\n', { flag: 'a' });
    await expect(migrate(OWNER_URL, dir, () => undefined)).rejects.toThrow(/changed after it was applied/);
  });
});

describe('row-level security', () => {
  it('hides other tenants and refuses writes into them', async () => {
    const seen = await db.withTenant(a.tenantId, userActor(a.users.org_owner!, ['org_owner']), (c) =>
      c.trx.selectFrom('legal_entity').select(['tenant_id']).execute(),
    );
    expect(seen.map((r) => r.tenant_id)).toEqual([a.tenantId]);

    await expect(
      db.withTenant(a.tenantId, userActor(a.users.org_owner!, ['org_owner']), (c) =>
        c.trx
          .insertInto('legal_entity')
          .values({ tenant_id: b.tenantId, name: 'X', oib: '12345678901', vat_id: 'HR12345678901', street: 's', postal_code: '1', city: 'c', country: 'HR' })
          .execute(),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('shows nothing without a tenant context', async () => {
    const rows = await db.db.selectFrom('app_user').selectAll().execute();
    expect(rows).toHaveLength(0);
  });
});

describe('audit trail', () => {
  it('chains events and detects tampering', async () => {
    const actor = userActor(a.users.billing_admin!, ['billing_admin']);
    await db.withTenant(a.tenantId, actor, async () => {
      await audit.record({ action: 'test.one', entityType: 'thing', entityId: '1', after: { amount: '10.00' } });
      await audit.record({ action: 'test.two', entityType: 'thing', entityId: '1', before: { amount: '10.00' }, after: { amount: '12.50' } });
      await audit.record({ action: 'test.three', entityType: 'thing', entityId: '2' });
    });
    await db.withTenant(b.tenantId, userActor(b.users.billing_admin!, ['billing_admin']), () =>
      audit.record({ action: 'test.other', entityType: 'thing', entityId: '9' }),
    );

    const history = await db.withTenant(a.tenantId, actor, () => audit.history('thing', '1'));
    expect(history.map((h) => h.seq)).toEqual(['1', '2']);
    expect(await db.withTenant(a.tenantId, actor, () => audit.verifyChain())).toBeNull();

    // Even the schema owner must disable the guard trigger to edit history; the chain still exposes it.
    await ownerQuery(`ALTER TABLE audit_event DISABLE TRIGGER audit_event_append_only;
      UPDATE audit_event SET after = '{"amount":"99.00"}' WHERE tenant_id = '${a.tenantId}' AND seq = 2;
      ALTER TABLE audit_event ENABLE TRIGGER audit_event_append_only;`);
    expect(await db.withTenant(a.tenantId, actor, () => audit.verifyChain())).toBe('2');
    expect(await db.withTenant(b.tenantId, userActor(b.users.billing_admin!, []), () => audit.verifyChain())).toBeNull();
  });

  it('refuses updates and deletes from the application', async () => {
    const actor = userActor(a.users.billing_admin!, ['billing_admin']);
    await expect(db.withTenant(a.tenantId, actor, (c) => c.trx.deleteFrom('audit_event').execute())).rejects.toThrow(/append-only|permission denied/);
    await expect(
      db.withTenant(a.tenantId, actor, (c) => c.trx.updateTable('audit_event').set({ action: 'x' }).execute()),
    ).rejects.toThrow(/append-only|permission denied/);
  });

  it('rolls back the audit entry with the failed change', async () => {
    const actor = userActor(a.users.billing_admin!, ['billing_admin']);
    await expect(
      db.withTenant(a.tenantId, actor, async () => {
        await audit.record({ action: 'test.rolled_back', entityType: 'thing', entityId: 'rb' });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await db.withTenant(a.tenantId, actor, () => audit.history('thing', 'rb'))).toHaveLength(0);
  });
});

describe('maker-checker approvals', () => {
  const approvals = new ApprovalsService(audit);
  const applied: unknown[] = [];
  approvals.register<{ value: string }>('test.setting', {
    approverRoles: ['finance_approver', 'org_owner'],
    validate: (p) => {
      if (!p.value) throw new Error('value required');
    },
    apply: async (p) => {
      applied.push(p.value);
    },
  });

  it('applies a change only when another user with an approver role approves', async () => {
    const maker = userActor(a.users.billing_admin!, ['billing_admin']);
    const req = await db.withTenant(a.tenantId, maker, () =>
      approvals.request({ kind: 'test.setting', entityType: 'setting', entityId: 'x', payload: { value: 'new' }, currentValue: { value: 'old' }, reason: 'test' }),
    );
    await expect(db.withTenant(a.tenantId, maker, () => approvals.approve(req.id))).rejects.toMatchObject({ code: 'self_approval' });
    await expect(
      db.withTenant(a.tenantId, userActor(a.users.billing_operator!, ['billing_operator']), () => approvals.approve(req.id)),
    ).rejects.toMatchObject({ code: 'missing_approver_role' });
    expect(applied).toEqual([]);

    const done = await db.withTenant(a.tenantId, userActor(a.users.finance_approver!, ['finance_approver']), () => approvals.approve(req.id, 'ok'));
    expect(done.status).toBe('approved');
    expect(applied).toEqual(['new']);
    await expect(
      db.withTenant(a.tenantId, userActor(a.users.org_owner!, ['org_owner']), () => approvals.approve(req.id)),
    ).rejects.toMatchObject({ code: 'approval_decided' });
  });

  it('allows only one pending change per record', async () => {
    const maker = userActor(a.users.billing_admin!, ['billing_admin']);
    await db.withTenant(a.tenantId, maker, () =>
      approvals.request({ kind: 'test.setting', entityType: 'setting', entityId: 'y', payload: { value: '1' }, reason: 'r' }),
    );
    await expect(
      db.withTenant(a.tenantId, maker, () => approvals.request({ kind: 'test.setting', entityType: 'setting', entityId: 'y', payload: { value: '2' }, reason: 'r' })),
    ).rejects.toMatchObject({ code: 'approval_pending' });
  });

  it('is enforced by the database too', async () => {
    const maker = a.users.billing_admin!;
    const [row] = await ownerQuery<{ id: string }>(
      `INSERT INTO approval_request (tenant_id, kind, entity_type, payload, reason, requested_by) VALUES ($1, 'test.setting', 'setting', '{}', 'r', $2) RETURNING id`,
      [a.tenantId, maker],
    );
    await expect(
      ownerQuery(`UPDATE approval_request SET status = 'approved', decided_by = $1, decided_at = now() WHERE id = $2`, [maker, row!.id]),
    ).rejects.toThrow(/approval_no_self_approval/);
  });
});
