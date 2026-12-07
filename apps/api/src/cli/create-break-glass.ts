// Usage (on the server, as the erp user):
//   ERP_BG_PASSWORD='<at least 16 chars>' node dist/cli/create-break-glass.js admin@example.hr "Break-glass admin"
// Prints the TOTP secret once; store it in the safe with the password.
import { SecretBox } from '../common/crypto/secret-box.js';
import { loadConfig, secretsKey } from '../infra/config/config.js';
import { Database } from '../infra/db/database.js';
import { createBreakGlassAccount } from '../auth/break-glass.js';

async function main(): Promise<void> {
  const [email, displayName = 'Break-glass administrator'] = process.argv.slice(2);
  const password = process.env.ERP_BG_PASSWORD;
  if (!email || !password) {
    console.error('Usage: ERP_BG_PASSWORD=... create-break-glass <email> [display name]');
    process.exit(2);
  }
  const config = loadConfig();
  if (!config.TENANT_ID) throw new Error('TENANT_ID is not configured');
  const db = new Database({ connectionString: config.DATABASE_URL, max: 1 });
  try {
    const created = await db.withTenant(config.TENANT_ID, { type: 'system', id: null }, (c) =>
      createBreakGlassAccount(c.trx, new SecretBox(secretsKey(config)), { tenantId: config.TENANT_ID!, email, displayName, password, roles: ['org_owner'] }),
    );
    console.log(`Created break-glass user ${created.userId}`);
    console.log(`TOTP secret (store it in the safe, it is not shown again): ${created.totpSecret}`);
    console.log(`Authenticator URI: ${created.otpauthUri}`);
  } finally {
    await db.close();
  }
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
