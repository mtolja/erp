// Development only: create a tenant and a mock Croatian legal entity, and print TENANT_ID for .env.
//   pnpm --filter @erp/api seed:dev
import { LAUNCH_RULES } from '@erp/domain';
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
    await seedMockCatalogue(client, tenantId);
    await seedDraftTaxRules(client, tenantId);
    console.log(`TENANT_ID=${tenantId}`);
  } finally {
    await client.end();
  }
}

/**
 * Mock catalogue (spec §2: real products, prices and KPD are entered by the team at go-live).
 * KPD codes are the draft guesses from discovery, not approved codes.
 */
const MOCK_ITEMS: [code: string, charge: string, unit: string, cls: string, supply: string, wht: string, group: string, hr: string, en: string, price: string, period: string | null, kpd: string][] = [
  ['PLAT-SUB', 'recurring', 'MON', 'saas_subscription', 'own_service', 'service', 'platform', 'Pretplata na platformu', 'Platform subscription', '450.00', 'month', '58.29.36'],
  ['SUPPORT', 'recurring', 'MON', 'support_maintenance', 'own_service', 'service', 'platform', 'Održavanje i podrška', 'Maintenance and support', '120.00', 'month', '62.20.30'],
  ['LIC-AGENT', 'recurring', 'MON', 'saas_subscription', 'own_service', 'licence', 'licences', 'Licenca agenta', 'Agent licence', '25.00', 'month', '58.29.36'],
  ['LIC-SUPERVISOR', 'recurring', 'MON', 'saas_subscription', 'own_service', 'licence', 'licences', 'Licenca supervizora', 'Supervisor licence', '35.00', 'month', '58.29.36'],
  ['USG-VOICE-MIN', 'usage', 'MIN', 'telecom_resale', 'resold_channel', 'service', 'usage', 'Govorni promet (minuta)', 'Voice traffic (minute)', '0.012000', null, '61.20.01'],
  ['USG-SMS', 'usage', 'C62', 'telecom_resale', 'resold_channel', 'service', 'usage', 'SMS poruke', 'SMS messages', '0.035000', null, '61.20.01'],
  ['USG-VAAS-SENTIMENT', 'usage', 'C62', 'ai_service', 'own_service', 'service', 'usage', 'VaaS analiza sentimenta (zahtjev)', 'VaaS sentiment analysis (request)', '0.004000', null, '58.29.36'],
  ['SETUP', 'one_time', 'C62', 'consulting', 'own_service', 'service', 'services', 'Implementacija', 'Implementation', '1500.00', null, '62.20.20'],
];

async function seedMockCatalogue(client: pg.Client, tenantId: string): Promise<void> {
  const any = await client.query('SELECT 1 FROM catalog_item WHERE tenant_id = $1 LIMIT 1', [tenantId]);
  if (any.rowCount) return;
  for (const [code, charge, unit, cls, supply, wht, group, hr, en, price, period, kpd] of MOCK_ITEMS) {
    const item = await client.query<{ id: string }>(
      `INSERT INTO catalog_item (tenant_id, code, charge_type, unit_code, service_class, supply_type, wht_type, grouping_category, status, active_from)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', '2026-01-01') RETURNING id`,
      [tenantId, code, charge, unit, cls, supply, wht, group],
    );
    const id = item.rows[0]!.id;
    await client.query(`INSERT INTO catalog_item_translation (item_id, tenant_id, lang, name) VALUES ($1, $2, 'hr', $3), ($1, $2, 'en', $4)`, [id, tenantId, hr, en]);
    await client.query(`INSERT INTO price_version (tenant_id, item_id, currency, unit_price, billing_period, valid_from) VALUES ($1, $2, 'EUR', $3, $4, '2026-01-01')`, [tenantId, id, price, period]);
    await client.query(`INSERT INTO kpd_mapping (tenant_id, item_id, kpd_code, valid_from, source) VALUES ($1, $2, $3, '2026-01-01', 'MOCK: draft guess from discovery, not approved')`, [tenantId, id, kpd]);
  }
  console.log(`Created ${MOCK_ITEMS.length} mock catalogue items`);
}

/**
 * Dev only: publishes the draft launch rules directly so previews work locally. In production the
 * first rule set goes through the maker-checker flow (Tax screen, approved by an organization owner).
 */
async function seedDraftTaxRules(client: pg.Client, tenantId: string): Promise<void> {
  const any = await client.query('SELECT 1 FROM tax_rule_set WHERE tenant_id = $1 LIMIT 1', [tenantId]);
  if (any.rowCount) return;
  await client.query(`INSERT INTO tax_rule_set (tenant_id, version, valid_from, rules, note) VALUES ($1, 1, '2026-01-01', $2, $3)`, [
    tenantId,
    JSON.stringify(LAUNCH_RULES),
    'MOCK: draft launch pack, not approved by the tax adviser',
  ]);
  console.log('Created draft tax rule set version 1');
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
