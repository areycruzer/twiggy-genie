import { z } from 'zod';
import { saveCart, snapshot, type Checkout } from './cart.js';
import { createOrder } from './orders.js';
import { CommerceError, type Cart, type Preview } from './schemas.js';

const ttlSeconds = z.coerce.number().finite().positive().parse(process.env.PREVIEW_TTL_SECONDS ?? 300);

type StoredConfirmation = {
  readonly cart_revision: number;
  readonly profile_revision: number;
  readonly expired: boolean;
  readonly consumed_at: Date | null;
  readonly requires_second_confirmation: boolean;
};

async function claim(checkout: Checkout, id: string, purpose: 'acknowledge' | 'place') {
  const { db, state, profile } = checkout;
  const { rows } = await db.query<StoredConfirmation>(
    `SELECT cart_revision, profile_revision, expires_at <= clock_timestamp() AS expired,
            consumed_at, requires_second_confirmation
       FROM previews WHERE id=$1 AND user_id=$2 FOR UPDATE`, [id, profile.user_id]);
  const record = rows[0];
  if (!record) throw new CommerceError('INVALID_CONFIRMATION', 'Preview this cart before ordering.', 400);
  if (record.consumed_at) throw new CommerceError('CONFIRMATION_USED', 'This preview has already been used.');
  if (record.expired) throw new CommerceError('CONFIRMATION_EXPIRED', 'The preview expired. Please review a new one.');
  if (record.cart_revision !== state.revision || record.profile_revision !== profile.revision) {
    throw new CommerceError('CART_CHANGED', 'Your cart or profile changed. Please review a new preview.');
  }
  if (purpose === 'place' && record.requires_second_confirmation) {
    throw new CommerceError('SECOND_CONFIRMATION_REQUIRED', 'This cart exceeds ₹2,000. Ask again before ordering.');
  }
  if (purpose === 'acknowledge' && !record.requires_second_confirmation) {
    throw new CommerceError('INVALID_ACKNOWLEDGEMENT', 'This preview does not need another acknowledgement.', 400);
  }
  const cart = await snapshot(checkout);
  const consumed = await db.query(
    `UPDATE previews SET consumed_at=clock_timestamp()
      WHERE id=$1 AND consumed_at IS NULL AND snapshot=$2::jsonb AND expires_at > clock_timestamp()`,
    [id, cart]);
  if (!consumed.rowCount) throw new CommerceError('CART_CHANGED', 'The preview has expired or changed. Preview again.');
  return cart;
}

export async function previewOrder(checkout: Checkout, acknowledgeId?: string): Promise<Preview> {
  const { db, profile } = checkout;
  const cart = acknowledgeId ? await claim(checkout, acknowledgeId, 'acknowledge') : await snapshot(checkout);
  if (!cart.items.length) throw new CommerceError('EMPTY_CART', 'Add a dish to your cart first.');
  const requiresSecondConfirmation = !acknowledgeId && cart.totalPaise > 200_000;
  const { rows } = await db.query<{ id: string; expires_at: Date }>(
    `INSERT INTO previews (user_id, profile_revision, cart_revision, snapshot, expires_at, requires_second_confirmation)
       VALUES ($1, $2, $3, $4, clock_timestamp() + $5 * interval '1 second', $6)
       RETURNING id, expires_at`,
    [profile.user_id, profile.revision, cart.revision, cart, ttlSeconds, requiresSecondConfirmation]);
  const preview = rows[0];
  if (!preview) throw new CommerceError('PREVIEW_FAILED', 'Unable to preview this order.', 503);
  return { ...cart, confirmationId: preview.id, expiresAt: preview.expires_at.toISOString(), requiresSecondConfirmation };
}

export async function placeOrder(checkout: Checkout, confirmationId: string) {
  const { db, profile } = checkout;
  const cart: Cart = await claim(checkout, confirmationId, 'place');
  const order = await createOrder(db, profile.user_id, { id: confirmationId, cart });
  await saveCart(db, profile.user_id, { revision: cart.revision + 1, quantities: new Map(), constraints: {} });
  return order;
}
