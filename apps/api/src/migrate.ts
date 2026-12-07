// CLI: node dist/migrate.js  (uses MIGRATION_DATABASE_URL, the schema owner's connection)
import { fileURLToPath } from 'node:url';
import { migrate } from './infra/db/migrator.js';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('MIGRATION_DATABASE_URL is required');
  process.exit(2);
}
const dir = process.env.MIGRATIONS_DIR ?? fileURLToPath(new URL('../migrations', import.meta.url));
migrate(url, dir)
  .then((n) => console.log(n === 0 ? 'Database is up to date' : `Applied ${n} migration(s)`))
  .catch((err: unknown) => {
    console.error((err as Error).message);
    process.exit(1);
  });
