// Development only: create a tenant and a mock Croatian legal entity, and print TENANT_ID for .env.
//   pnpm --filter @erp/api seed:dev
import pg from 'pg';

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') throw new Error('seed:dev must not run in production');
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is required (schema owner connection)');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const existing = await client.query<{ id: string }>('SELECT id FROM tenant ORDER BY created_at LIMIT 1');
    let tenantId = existing.rows[0]?.id;
    if (!tenantId) {
      tenantId = (await client.query<{ id: string }>(`INSERT INTO tenant (name) VALUES ('Demo d.o.o.') RETURNING id`)).rows[0]!.id;
      // Mock data only; the real company data is entered at go-live.
      await client.query(
        `INSERT INTO legal_entity (tenant_id, name, oib, vat_id, street, postal_code, city, country, email)
         VALUES ($1, 'Demo d.o.o.', '12345678903', 'HR12345678903', 'Radnička cesta 1', '10000', 'Zagreb', 'HR', 'billing@demo.example')`,
        [tenantId],
      );
      console.log('Created demo tenant and legal entity');
    }
    console.log(`TENANT_ID=${tenantId}`);
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
