import { pool } from './db.js';
import { cartSchema, stages } from './commerce/schemas.js';

export async function favoriteDishes(userId: string) {
  const { rows } = await pool.query<{ snapshot: unknown }>(
    `SELECT snapshot FROM orders
       WHERE user_id = $1 AND cancelled_at IS NULL
       AND (status = 'DELIVERED' OR created_at + stage_seconds * $2 * interval '1 second' <= now())
       ORDER BY created_at DESC, id DESC LIMIT 12`, [userId, stages.length - 1]);
  const counts = new Map<string, number>();
  for (const { snapshot } of rows) {
    for (const dish of cartSchema.parse(snapshot).items) {
      counts.set(dish.id, (counts.get(dish.id) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([dishId]) => dishId);
}
