import express, { Router } from 'express';
import { auth, verifyIdentity } from './server/auth.js';
import { chat } from './server/chat.js';
import { execute, listOrders } from './server/commerce/index.js';
import { pool } from './server/db.js';
import { errorHandler, rateLimit, verifyOrigin } from './server/http.js';
import { mcp } from './server/mcp.js';
import { modelMode } from './server/model.js';
import { streamOrders } from './server/order-stream.js';

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1' || process.env.VERCEL === '1') app.set('trust proxy', 1);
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
commerce.get('/orders/stream', rateLimit(120), streamOrders);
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
app.use(errorHandler);

export default app;
