import type { PoolClient } from 'pg';
import { z } from 'zod';
import { transaction } from '../db.js';
import { cartSchema, CommerceError, stages, type Cart, type Order } from './schemas.js';

type StoredOrder = {
  readonly id: string;
  readonly status: Order['status'];
  readonly snapshot: unknown;
  readonly created_at: Date;
  readonly cancelled_at: Date | null;
  readonly stage_seconds: number;
};

function statusAt(row: StoredOrder, now: Date) {
  const until = row.cancelled_at ?? now;
  const elapsed = Math.max(0, until.getTime() - row.created_at.getTime());
  const index = Math.min(stages.length - 1, Math.floor(elapsed / (row.stage_seconds * 1000)));
  const lastStage = stages.findIndex(stage => stage === row.status);
  const effectiveIndex = Math.max(index, lastStage);
  const timeline: Order['timeline'] = stages.slice(0, effectiveIndex + 1).map((status, position) => ({
    status, at: new Date(row.created_at.getTime() + position * row.stage_seconds * 1000).toISOString(),
  }));
  if (row.cancelled_at) {
    timeline.push({ status: 'CANCELLED', at: row.cancelled_at.toISOString() });
  }
  const status = timeline.at(-1)?.status ?? 'PLACED';
  return { timeline, status, canCancel: status === 'PLACED' || status === 'ACCEPTED' };
}

function formatOrder(row: StoredOrder, now: Date): Order {
  const cart = cartSchema.parse(row.snapshot);
  return {
    orderId: row.id, createdAt: row.created_at.toISOString(), cart, totalPaise: cart.totalPaise,
    ...statusAt(row, now),
  };
}

const stageSeconds = z.coerce.number().finite().positive().parse(process.env.ORDER_STAGE_SECONDS ?? 30);

export async function createOrder(db: PoolClient, userId: string, purchase: { id: string; cart: Cart }) {
  const { rows } = await db.query<StoredOrder>(
    `INSERT INTO orders (user_id, preview_id, snapshot, stage_seconds)
       VALUES ($1, $2, $3, $4) RETURNING *`,
    [userId, purchase.id, purchase.cart, stageSeconds]);
  const order = rows[0];
  if (!order) throw new CommerceError('ORDER_FAILED', 'Unable to save the order.', 503);
  return formatOrder(order, order.created_at);
}

type OrderFilter = { readonly orderId?: string; readonly cancel?: boolean };

async function reconcile(db: PoolClient, userId: string, filter: OrderFilter): Promise<Order[]> {
  const { rows } = await db.query<StoredOrder>(
    `SELECT * FROM orders WHERE user_id = $1 AND ($2::uuid IS NULL OR id = $2)
      ORDER BY created_at DESC, id LIMIT 50 FOR UPDATE`, [userId, filter.orderId ?? null]);
  if (!rows.length) return [];
  const { rows: times } = await db.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  const now = times[0]?.now;
  if (!now) throw new CommerceError('CLOCK_UNAVAILABLE', 'Unable to check order status.', 503);
  const orders: Order[] = [];
  for (const row of rows) {
    const order = formatOrder(row, now);
    if (filter.cancel && order.status !== 'CANCELLED') {
      if (!order.canCancel) {
        throw new CommerceError('TOO_LATE_TO_CANCEL', 'Preparation has started. This order can no longer be cancelled.');
      }
      await db.query("UPDATE orders SET status='CANCELLED', cancelled_at=$2 WHERE id=$1", [row.id, now]);
      orders.push(formatOrder({ ...row, cancelled_at: now, status: 'CANCELLED' }, now));
    } else {
      if (row.status !== order.status) {
        await db.query('UPDATE orders SET status=$2 WHERE id=$1', [row.id, order.status]);
      }
      orders.push(order);
    }
  }
  return orders;
}

export function listOrders(userId: string) {
  return transaction(db => reconcile(db, userId, {}));
}

export async function orderAction(db: PoolClient, userId: string, filter: OrderFilter) {
  const [order] = await reconcile(db, userId, filter);
  if (!order) throw new CommerceError('ORDER_NOT_FOUND', 'Order not found.', 404);
  return order;
}
