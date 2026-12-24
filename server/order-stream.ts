import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { RequestHandler } from 'express';
import { verifyIdentity } from './auth.js';
import { listOrders } from './commerce/index.js';
import { HttpError } from './http.js';

export const streamOrders: RequestHandler = async (req, res) => {
  const connection = new AbortController();
  res.once('close', () => connection.abort());
  // Bound each serverless invocation. Reconnecting clients get a full snapshot.
  const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(45_000)]);
  let previous: string | undefined;
  try {
    while (!signal.aborted) {
      const { userId } = await verifyIdentity(req, 'web');
      const orders = await listOrders(userId);
      if (signal.aborted) break;
      if (!res.headersSent) {
        res.set({
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'private, no-store, no-transform',
          'X-Accel-Buffering': 'no',
        });
        if (req.method === 'HEAD') break;
      }
      const version = orders.map(order => order.orderId + ':' + order.status).join(',');
      const frame = version !== previous
        ? `data: ${JSON.stringify({ orders })}\n\n`
        : 'event: heartbeat\ndata: {}\n\n';
      if (!res.write(frame)) await once(res, 'drain', { signal });
      previous = version;
      if (orders.every(order => order.status === 'DELIVERED' || order.status === 'CANCELLED')) break;
      await delay(4_000, undefined, { signal });
    }
  } catch (error) {
    const signedOut = res.headersSent && error instanceof HttpError && error.status === 401;
    if (!signal.aborted && !signedOut) throw error;
  }
  res.end();
};
