import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { pool, transaction } from '../server/db.js';

const url = 'https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip';
const expectedHash = 'c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f';
const output = join(process.cwd(), '.data');
const archive = process.env.DATASET_ZIP ?? join(output, 'twiggy_genie_v1.zip');
const run = promisify(execFile);

const restaurant = z.object({
  id: z.string().regex(/^R\d{3}$/), name: z.string(), city: z.string(), cuisine: z.string(),
  description: z.string(), lat: z.number(), lng: z.number(), rating: z.number(),
  open_hours: z.string(), is_open: z.boolean(), price_band: z.number().int(),
});
const dish = z.object({
  id: z.string().regex(/^D\d{4}$/), restaurant_id: z.string(), name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5), allergens: z.array(z.string()),
  price: z.number().positive(), prep_minutes: z.number().int(), rating: z.number(),
});
const intent = z.object({
  id: z.number().int(),
  profile: z.object({ city: z.string(), diet: z.string(), allergens: z.array(z.string()), budget: z.number().optional() }),
  text: z.string(), expect: z.record(z.string(), z.unknown()),
});

async function loadArchive() {
  try {
    return await readFile(archive);
  } catch (error) {
    if (process.env.DATASET_ZIP || !(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Dataset download returned HTTP ${response.status}.`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 2_000_000) throw new Error('Dataset archive exceeded the expected size.');
    await writeFile(archive, bytes);
    return bytes;
  }
}

async function extract<T>(filename: string, schema: z.ZodType<T>, count: number) {
  const { stdout } = await run('unzip', ['-p', archive, `twiggy_genie_v1/${filename}`], { maxBuffer: 2_000_000 });
  const rows = z.array(schema).length(count).parse(JSON.parse(stdout));
  await writeFile(join(output, filename), stdout);
  return rows;
}

try {
  await mkdir(output, { recursive: true });
  const data = await loadArchive();
  if (createHash('sha256').update(data).digest('hex') !== expectedHash) {
    throw new Error('Dataset checksum differs from the verified organizer archive.');
  }
  const [restaurants, dishes, intents] = await Promise.all([
    extract('restaurants.json', restaurant, 120),
    extract('dishes.json', dish, 3000),
    extract('intents.json', intent, 40),
  ]);
  if (new Set(restaurants.map(row => row.id)).size !== restaurants.length ||
      new Set(dishes.map(row => row.id)).size !== dishes.length ||
      new Set(intents.map(row => row.id)).size !== intents.length) {
    throw new Error('The dataset contains duplicate IDs.');
  }
  if (restaurants.some(row => dishes.filter(item => item.restaurant_id === row.id).length !== 25)) {
    throw new Error('The dataset does not have exactly 25 dishes per restaurant.');
  }
  await transaction(async (client) => {
    await client.query(`INSERT INTO restaurants
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(id text,name text,city text,cuisine text,description text,
        lat double precision,lng double precision,rating double precision,open_hours text,is_open boolean,price_band smallint)
      ON CONFLICT (id) DO UPDATE SET name=excluded.name,city=excluded.city,cuisine=excluded.cuisine,
        description=excluded.description,lat=excluded.lat,lng=excluded.lng,rating=excluded.rating,
        open_hours=excluded.open_hours,is_open=excluded.is_open,price_band=excluded.price_band`, [JSON.stringify(restaurants)]);
    await client.query(`INSERT INTO dishes
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(id text,restaurant_id text,name text,veg_type text,
        jain_friendly boolean,spice_level smallint,allergens text[],price_paise integer,prep_minutes smallint,rating double precision)
      ON CONFLICT (id) DO UPDATE SET restaurant_id=excluded.restaurant_id,name=excluded.name,veg_type=excluded.veg_type,
        jain_friendly=excluded.jain_friendly,spice_level=excluded.spice_level,allergens=excluded.allergens,
        price_paise=excluded.price_paise,prep_minutes=excluded.prep_minutes,rating=excluded.rating`,
    [JSON.stringify(dishes.map(({ price, ...row }) => ({ ...row, price_paise: Math.round(price * 100) })))]);
  });
  console.log(`Seeded ${restaurants.length} restaurants, ${dishes.length} dishes and extracted ${intents.length} official intents.`);
} finally {
  await pool.end();
}
