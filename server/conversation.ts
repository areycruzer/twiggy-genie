import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { pool, transaction } from './db.js';
import { definitions } from './commerce/index.js';
import { HttpError } from './http.js';
import type { Outcome } from './agent.js';

const pendingSchema = z.object({
  confirmationId: z.string().uuid(), totalPaise: z.number().int(), expiresAt: z.string().datetime(),
  stage: z.enum(['initial', 'high-spend']), secondRequired: z.boolean(),
});
const searchContext = z.object({
  filters: definitions.search_restaurants.inputSchema,
  dishId: z.string(),
  optionIds: z.array(z.string()).min(1).max(3).optional(),
});
type Store = { pending: unknown; previous_query: unknown };
type Message = { readonly role: 'user' | 'assistant'; readonly text: string };

function currentPending(value: unknown) {
  const pending = pendingSchema.nullable().parse(value);
  return pending && Date.parse(pending.expiresAt) > Date.now() ? pending : null;
}

export async function history(userId: string) {
  const [state, messages] = await Promise.all([
    pool.query<Store>('SELECT pending,previous_query FROM conversations WHERE user_id=$1', [userId]),
    pool.query<Message>(`SELECT role,text FROM
      (SELECT role,text,id FROM chat_messages WHERE user_id=$1 ORDER BY id DESC LIMIT 40) recent ORDER BY id`, [userId]),
  ]);
  return { pending: currentPending(state.rows[0]?.pending ?? null), messages: messages.rows };
}

export async function acquireTurn(userId: string) {
  const id = randomUUID();
  await pool.query('INSERT INTO conversations(user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  const store = (await pool.query<Store>(`UPDATE conversations SET active_turn=$2,active_until=now()+interval '75 seconds'
    WHERE user_id=$1 AND (active_turn IS NULL OR active_until < now()) RETURNING pending,previous_query`, [userId, id])).rows[0];
  if (!store) throw new HttpError('TURN_IN_PROGRESS', 'Wait for the current response to finish.', 409);
  return { id, pending: currentPending(store.pending), previous: searchContext.nullable().parse(store.previous_query) };
}

export async function finishTurn(userId: string, turnId: string, result: Outcome, input: string) {
  await transaction(async client => {
    const changed = await client.query(`UPDATE conversations SET pending=$3,previous_query=CASE WHEN $4 THEN $5::jsonb ELSE previous_query END,
      active_turn=NULL,active_until=NULL WHERE user_id=$1 AND active_turn=$2`,
    [userId, turnId, result.pending ? JSON.stringify(result.pending) : null, result.previous !== undefined,
      result.previous ? JSON.stringify(result.previous) : null]);
    if (changed.rowCount !== 1) throw new HttpError('TURN_EXPIRED', 'The conversation changed. Try again.', 409);
    await client.query(`INSERT INTO chat_messages(user_id,role,text) VALUES ($1,'user',$2),($1,'assistant',$3)`,
      [userId, input, result.text]);
  });
}

export async function releaseTurn(userId: string, turnId: string) {
  await pool.query('UPDATE conversations SET active_turn=NULL,active_until=NULL WHERE user_id=$1 AND active_turn=$2', [userId, turnId]);
}

export async function latestOrder(userId: string, text: string) {
  if (!/\b(?:order|track|status)\b/i.test(text)) return null;
  const reference = /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/i.exec(text)?.[0]
    ?? /\b(?:order|id|track)\s+#?([\da-f]{8})\b/i.exec(text)?.[1]
    ?? /#([\da-f]{8})\b/i.exec(text)?.[1];
  if (reference) {
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM orders WHERE user_id=$1 AND id::text LIKE $2 LIMIT 2', [userId, reference.toLowerCase() + '%'],
    );
    return rows.length === 1 ? rows[0]?.id ?? null : null;
  }
  const cancel = /^\s*(?:please\s+)?cancel\b/i.test(text);
  const unqualified = /^\s*(?:please\s+)?cancel\s+(?:(?:my|the|that|latest|last)\s+)*order(?:\s+please)?[.! ]*$/i.test(text);
  if (cancel && !unqualified) return null;
  if (/\border\s+#?\d+/i.test(text)) return null;
  return (await pool.query<{ id: string }>('SELECT id FROM orders WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [userId])).rows[0]?.id ?? null;
}
