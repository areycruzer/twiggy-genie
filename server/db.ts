import pg from 'pg';
import type { PoolClient } from 'pg';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('Set DATABASE_URL to a PostgreSQL connection string.');

export const pool = new pg.Pool({
  connectionString: databaseUrl,
  max: 8,
  idleTimeoutMillis: 15_000,
  connectionTimeoutMillis: 8_000,
  statement_timeout: 10_000,
});
pool.on('error', () => console.error('An idle database connection closed.'));

export async function transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
