import type { PoolClient } from 'pg';
import { entries } from './catalog.js';
import { blockedBy, effectivePolicy, loadProfile, tighten, type Profile } from './policy.js';
import { CommerceError, restrictions, type Cart, type Change, type Restrictions } from './schemas.js';

type CartState = {
  readonly revision: number;
  readonly constraints: Restrictions;
  readonly quantities: ReadonlyMap<string, number>;
};

export type Checkout = {
  readonly db: PoolClient;
  readonly profile: Profile;
  readonly state: CartState;
};

// Every write locks the same user's profile first, then their single cart.
// This also serializes the first creation of an empty cart with profile edits.
export async function lockCart(db: PoolClient, userId: string): Promise<Checkout> {
  const profile = await loadProfile(db, userId, true);
  await db.query('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
  const result = await db.query<{ revision: number; restrictions: unknown }>(
    'SELECT revision, restrictions FROM carts WHERE user_id = $1 FOR UPDATE', [userId]);
  const row = result.rows[0];
  if (!row) throw new CommerceError('CART_UNAVAILABLE', 'Unable to open your cart.', 503);
  const { rows } = await db.query<{ dish_id: string; quantity: number }>(
    'SELECT dish_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY dish_id', [userId]);
  return { db, profile, state: {
    revision: row.revision, constraints: restrictions.parse(row.restrictions),
    quantities: new Map(rows.map(item => [item.dish_id, item.quantity])),
  }};
}

export async function snapshot({ db, profile, state }: Checkout, checkPolicy = true): Promise<Cart> {
  const policy = effectivePolicy(profile, state.constraints);
  const records = await entries(db, profile, { dishIds: [...state.quantities.keys()] });
  if (records.length !== state.quantities.size) {
    throw new CommerceError('DISH_NOT_FOUND', 'An item is unavailable.', 404);
  }
  const first = records[0]?.restaurant;
  const items = records.map(({ dish, restaurant }) => {
    if (checkPolicy) {
      if (restaurant.city !== profile.city) {
        throw new CommerceError('OUTSIDE_CITY', 'Select a restaurant in your delivery city.');
      }
      if (!restaurant.isOpen) throw new CommerceError('RESTAURANT_CLOSED', 'This restaurant is closed.');
      if (first?.id !== dish.restaurantId) {
        throw new CommerceError('MIXED_RESTAURANTS', 'Finish the current cart or remove its items before switching restaurants.');
      }
      const blocked = blockedBy(dish, policy);
      if (blocked) throw blocked;
    }
    const quantity = state.quantities.get(dish.id);
    if (!quantity || quantity > 99) {
      throw new CommerceError('INVALID_QUANTITY', 'Choose between 1 and 99 of this dish.', 400);
    }
    return { ...dish, quantity, lineTotalPaise: quantity * dish.pricePaise };
  });
  const totalPaise = items.reduce((total, item) => total + item.lineTotalPaise, 0);
  if (checkPolicy && totalPaise > policy.capPaise) {
    throw new CommerceError('BUDGET_EXCEEDED',
      `The cart would cost ₹${totalPaise / 100}, above the ₹${policy.capPaise / 100} limit. Choose less or adjust your budget.`);
  }
  return {
    revision: state.revision, items, totalPaise,
    etaMinutes: Math.max(0, ...items.map(item => item.etaMinutes)),
    restaurantId: first?.id ?? null, restaurantName: first?.name ?? null,
  };
}

function applyChange(state: CartState, input: Change): CartState {
  if (input.expectedRevision !== undefined && state.revision !== input.expectedRevision) {
    throw new CommerceError('CART_CHANGED', 'The cart changed. Refresh and try again.');
  }
  const quantities = new Map(state.quantities);
  const operation = input.operation ?? 'add';
  const previousId = operation === 'swap' ? input.replaceDishId : input.dishId;
  if (!previousId || (operation === 'swap' && input.dishId === previousId)) {
    throw new CommerceError('INVALID_SWAP', 'Specify a different replacement for a cart item.', 400);
  }
  if (operation !== 'swap' && input.replaceDishId) {
    throw new CommerceError('INVALID_SWAP', 'Use the swap operation to replace a dish.', 400);
  }
  const current = quantities.get(previousId);
  if (operation !== 'add' && !current) {
    throw new CommerceError('ITEM_NOT_IN_CART', 'The selected item is no longer in your cart.', 404);
  }
  switch (operation) {
    case 'add':
      quantities.set(input.dishId, (current ?? 0) + (input.quantity ?? 1));
      break;
    case 'set':
      quantities.set(input.dishId, input.quantity ?? 1);
      break;
    case 'remove':
      quantities.delete(input.dishId);
      break;
    case 'swap':
      quantities.delete(previousId);
      quantities.set(input.dishId, (quantities.get(input.dishId) ?? 0) + (input.quantity ?? current ?? 1));
      break;
  }
  return {
    revision: state.revision + 1, quantities,
    constraints: quantities.size ? tighten(state.constraints, input) : {},
  };
}

export async function saveCart(db: PoolClient, userId: string, state: CartState) {
  await db.query('UPDATE carts SET revision=$2, restrictions=$3 WHERE user_id=$1',
    [userId, state.revision, state.constraints]);
  await db.query('DELETE FROM cart_items WHERE user_id=$1', [userId]);
  if (state.quantities.size) {
    await db.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity)
       SELECT $1, * FROM unnest($2::text[], $3::int[])`,
      [userId, [...state.quantities.keys()], [...state.quantities.values()]]);
  }
}

export async function changeCart(checkout: Checkout, input: Change) {
  const state = applyChange(checkout.state, input);
  // Removing is always safe and must remain possible after an allergy or city edit.
  const result = await snapshot({ ...checkout, state }, input.operation !== 'remove');
  await saveCart(checkout.db, checkout.profile.user_id, state);
  return result;
}
