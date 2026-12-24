import express from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import app from '../index.js';
import { pool } from './db.js';
import { modelMode } from './model.js';

const port = z.coerce.number().int().min(1).max(65535).parse(process.env.PORT ?? '3000');
const assets = resolve('dist');
app.use(express.static(assets));
app.get('/', (_req, res) => {
  const entry = resolve(assets, 'index.html');
  if (existsSync(entry)) res.sendFile(entry);
  else res.status(503).send('Run npm run build to serve the Genie web app.');
});

const listener = app.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`Twiggy Genie on port ${port} (${modelMode()} mode)`));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  listener.close(() => { void pool.end(); });
});
