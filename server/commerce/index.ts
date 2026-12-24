import type { PoolClient } from 'pg';
import type { z } from 'zod';
import { transaction } from '../db.js';
import { catalog } from './catalog.js';
import { changeCart, lockCart, snapshot } from './cart.js';
import { placeOrder, previewOrder } from './checkout.js';
import { orderAction } from './orders.js';
import { loadProfile } from './policy.js';
import { CommerceError, definitions, type ToolName } from './schemas.js';

export { CommerceError, definitions } from './schemas.js';
export type { Cart, Dish, Restaurant, Preview, Order, ToolName, Diet, Change, Search } from './schemas.js';
export { listOrders } from './orders.js';
export { normalizeAllergen, normalizeAllergens } from './policy.js';

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(definitions, name);
}

type Output<Name extends ToolName> = z.infer<(typeof definitions)[Name]['outputSchema']>;

export function execute<Name extends ToolName>(userId: string, tool: Name, input: unknown): Promise<Output<Name>>;
export function execute(userId: string, tool: string, input: unknown): Promise<Output<ToolName>>;
export async function execute(userId: string, tool: string, input: unknown) {
  if (!isToolName(tool)) throw new CommerceError('UNKNOWN_TOOL', 'Unknown operation.', 404);
  return transaction(async db => {
    const result = await dispatch(db, { userId, tool, input });
    return definitions[tool].outputSchema.parse(result);
  });
}

type Request = { readonly userId: string; readonly tool: ToolName; readonly input: unknown };

async function dispatch(db: PoolClient, { userId, tool, input }: Request) {
  switch (tool) {
    case 'search_restaurants':
    case 'get_menu': {
      const filters = definitions[tool].inputSchema.parse(input);
      return catalog(db, await loadProfile(db, userId), { filters, menu: tool === 'get_menu' });
    }
    case 'view_cart':
      definitions[tool].inputSchema.parse(input);
      return snapshot(await lockCart(db, userId), false);
    case 'add_to_cart': {
      const change = definitions[tool].inputSchema.parse(input);
      return changeCart(await lockCart(db, userId), change);
    }
    case 'preview_order': {
      const { acknowledgeId } = definitions[tool].inputSchema.parse(input);
      return previewOrder(await lockCart(db, userId), acknowledgeId);
    }
    case 'place_order': {
      const { confirmationId } = definitions[tool].inputSchema.parse(input);
      return placeOrder(await lockCart(db, userId), confirmationId);
    }
    case 'track_order':
    case 'cancel_order': {
      const { orderId } = definitions[tool].inputSchema.parse(input);
      return orderAction(db, userId, { orderId, cancel: tool === 'cancel_order' });
    }
  }
}
