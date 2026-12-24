import express, { Router } from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { auth, verifyIdentity } from './auth.js';
import { chat } from './chat.js';
import { execute, listOrders } from './commerce/index.js';
import { pool } from './db.js';
import { errorHandler, rateLimit, verifyOrigin } from './http.js';
import { mcp } from './mcp.js';
import { modelMode } from './model.js';

const port = z.coerce.number().int().min(1).max(65535).parse(process.env.PORT ?? '3000');
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'DENY');
  next();
});
app.use(express.json({ limit: '64kb' }));
app.get('/healthz', async (_req, res) => {
  const counts = (await pool.query<{ restaurants: number; dishes: number }>(`SELECT
    (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes`)).rows[0];
  const ready = counts?.restaurants === 120 && counts.dishes === 3000;
  res.status(ready ? 200 : 503).json({ ready, ...counts, mode: modelMode() });
});

app.use('/mcp', rateLimit(1800), mcp);
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, verifyOrigin);

for (const path of ['/auth/signup', '/auth/login', '/auth/demo']) app.use(`/api${path}`, rateLimit(20));
app.use('/api/eval/token', rateLimit(160));
app.use('/api/chat', rateLimit(180));
app.use('/api', auth, chat);

const commerce = Router();
commerce.get('/restaurants', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  const input = Object.fromEntries(Object.entries(req.query).map(([key, value]) =>
    [key, typeof value === 'string' && /^(maxPrice|minRating|maxEtaMinutes|minSpiceLevel|maxSpiceLevel|maxTotal|limit|quantity)$/.test(key)
      ? Number(value) : key === 'vegOnly' ? value === 'true' : value]));
  res.json(await execute(userId, 'search_restaurants', input));
});
commerce.get('/restaurants/:id/menu', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json(await execute(userId, 'get_menu', { restaurantId: req.params.id }));
});
commerce.get('/cart', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json(await execute(userId, 'view_cart', {}));
});
commerce.post('/cart', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json(await execute(userId, 'add_to_cart', req.body));
});
commerce.post('/checkout/preview', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json(await execute(userId, 'preview_order', req.body ?? {}));
});
commerce.post('/checkout/place', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json(await execute(userId, 'place_order', req.body));
});
commerce.get('/orders', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json({ orders: await listOrders(userId) });
});
commerce.get('/orders/:id', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json(await execute(userId, 'track_order', { orderId: req.params.id }));
});
commerce.post('/orders/:id/cancel', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json(await execute(userId, 'cancel_order', { orderId: req.params.id }));
});
app.use('/api', commerce);
app.use('/api', (_req, res) => { res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No API route matches that path.' } }); });

const assets = resolve('dist');
app.use(express.static(assets));
app.get('/', (_req, res) => {
  const entry = resolve(assets, 'index.html');
  if (existsSync(entry)) res.sendFile(entry);
  else res.status(503).send('Run npm run build to serve the Genie web app.');
});
app.use(errorHandler);

const listener = app.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`Twiggy Genie on port ${port} (${modelMode()} mode)`));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  listener.close(() => { void pool.end(); });
});
