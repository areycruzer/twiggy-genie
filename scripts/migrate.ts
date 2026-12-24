import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pool, transaction } from '../server/db.js';

try {
  const root = join(process.cwd(), 'migrations');
  const files = (await readdir(root)).filter(name => /^\d+_[\w-]+\.sql$/.test(name)).sort();
  if (files.length === 0) throw new Error('No SQL migrations found.');
  await transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(170690329)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const name of files) {
      const existing = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name]);
      if (existing.rowCount) continue;
      await client.query(await readFile(join(root, name), 'utf8'));
      await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [name]);
      console.log('Applied', name);
    }
  });
  console.log('Database migrations up to date.');
} finally {
  await pool.end();
}
