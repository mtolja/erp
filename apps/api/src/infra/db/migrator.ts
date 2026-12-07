import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

export interface MigrationFile {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export async function readMigrations(dir: string): Promise<MigrationFile[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const result: MigrationFile[] = [];
  for (const file of files) {
    const m = FILE_PATTERN.exec(file);
    if (!m) throw new Error(`Migration file name must look like 0001_name.sql: ${file}`);
    const sql = await readFile(path.join(dir, file), 'utf8');
    result.push({ version: Number(m[1]), name: m[2]!, sql, checksum: createHash('sha256').update(sql).digest('hex') });
  }
  result.forEach((mig, i) => {
    if (mig.version !== i + 1) throw new Error(`Migrations must be numbered without gaps; expected ${i + 1}, found ${mig.version}`);
  });
  return result;
}

/**
 * Forward-only migration runner. Each file runs in its own transaction under an advisory lock,
 * so two deploys cannot migrate at once. An applied file whose content changed stops the run.
 */
export async function migrate(connectionString: string, dir: string, log: (msg: string) => void = console.log): Promise<number> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migration (
      version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = new Map<number, string>(
      (await client.query<{ version: number; checksum: string }>('SELECT version, checksum FROM schema_migration')).rows.map((r) => [
        r.version,
        r.checksum,
      ]),
    );
    let count = 0;
    for (const mig of await readMigrations(dir)) {
      const known = applied.get(mig.version);
      if (known !== undefined) {
        if (known !== mig.checksum) throw new Error(`Migration ${mig.version}_${mig.name} was changed after it was applied`);
        continue;
      }
      log(`Applying ${String(mig.version).padStart(4, '0')}_${mig.name}`);
      await client.query('BEGIN');
      try {
        await client.query(mig.sql);
        await client.query('INSERT INTO schema_migration (version, name, checksum) VALUES ($1, $2, $3)', [mig.version, mig.name, mig.checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${mig.version}_${mig.name} failed: ${(err as Error).message}`, { cause: err });
      }
      count++;
    }
    return count;
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)').catch(() => undefined);
    await client.end();
  }
}
