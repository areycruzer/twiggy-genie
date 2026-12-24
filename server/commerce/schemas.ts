import { z } from 'zod';

export class CommerceError extends Error {
  readonly name = 'CommerceError';
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
  }
}

const text = z.string().trim().min(1).max(120);
const money = z.number().finite().positive().max(10_000_000);
const spice = z.number().int().min(0).max(5);
const quantity = z.number().int().min(1).max(99);
const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
const dishId = z.string().trim().regex(/^D\d{4}$/);
const restaurantId = z.string().trim().regex(/^R\d{3}$/);
const revision = z.number().int().nonnegative();
const minutes = z.number().int().nonnegative();
const paise = z.number().int().nonnegative();

export const restrictions = z.object({
  diet: diet.optional().describe('An extra restriction. Cannot relax the account diet.'),
  excludeAllergens: z.array(text).max(32).optional(),
  maxTotal: money.optional().describe('Maximum whole cart price in rupees.'),
});

const search = restrictions.extend({
  city: text.optional(),
  cuisine: text.optional(),
  query: text.optional(),
  dishOnly: z.boolean().optional().describe('Match query against the dish name or ID only.'),
  restaurantName: text.optional().describe('Exact restaurant name, independent of the dish query.'),
  vegOnly: z.boolean().optional(),
  maxPrice: money.optional().describe('Maximum unit price in rupees.'),
  minRating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating.'),
  maxEtaMinutes: minutes.optional(),
  minSpiceLevel: spice.optional(),
  maxSpiceLevel: spice.optional(),
  quantity: quantity.optional(),
  limit: z.number().int().min(1).max(100).optional(),
  restaurantId: restaurantId.optional(),
}).strict();

const change = restrictions.extend({
  dishId,
  operation: z.enum(['add', 'set', 'remove', 'swap']).optional(),
  replaceDishId: dishId.optional().describe('For swap, the item to remove. dishId selects its replacement.'),
  quantity: quantity.optional().describe('Default 1. Swap keeps the old quantity when omitted.'),
  expectedRevision: revision.optional().describe('Cart revision returned by view_cart.'),
}).strict();

const restaurant = z.object({
  id: restaurantId, name: z.string(), city: z.string(), cuisine: z.string(),
  rating: z.number(), isOpen: z.boolean(), openHours: z.string(),
  priceBand: z.number(), etaMinutes: minutes,
});
const dish = z.object({
  id: dishId, name: z.string(), restaurantId, restaurantName: z.string(),
  vegType: z.enum(['veg','egg','nonveg']), jainFriendly: z.boolean(),
  spiceLevel: spice, allergens: z.array(z.string()), pricePaise: paise,
  prepMinutes: minutes, rating: z.number(), etaMinutes: minutes,
});

export const cartSchema = z.object({
  revision,
  items: z.array(dish.extend({ quantity, lineTotalPaise: paise })),
  totalPaise: paise, etaMinutes: minutes,
  restaurantId: restaurantId.nullable(), restaurantName: z.string().nullable(),
});
const preview = cartSchema.extend({
  confirmationId: z.string().uuid(), expiresAt: z.string().datetime(),
  requiresSecondConfirmation: z.boolean(),
});

export const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
const status = z.enum([...stages, 'CANCELLED']);
const order = z.object({
  orderId: z.string().uuid(), status, createdAt: z.string().datetime(),
  cart: cartSchema, canCancel: z.boolean(), totalPaise: paise,
  timeline: z.array(z.object({ status, at: z.string().datetime() })),
});
const orderInput = z.object({ orderId: z.string().uuid() }).strict();

export const definitions = {
  search_restaurants: {
    description: 'Search open restaurants and eligible dishes in your city. Prices in inputs are INR, outputs in paise. Results match all filters together.',
    inputSchema: search,
    outputSchema: z.object({ restaurants: z.array(restaurant), dishes: z.array(dish) }),
  },
  get_menu: {
    description: 'Read the eligible menu of a specific restaurant. Check isOpen before ordering.',
    inputSchema: search.extend({ restaurantId }),
    outputSchema: z.object({ restaurant, dishes: z.array(dish) }),
  },
  add_to_cart: {
    description: 'Add, set quantity, remove, or atomically swap a dish. Use any stricter user constraints on every add. Returns the updated cart.',
    inputSchema: change, outputSchema: cartSchema,
  },
  view_cart: {
    description: 'Read your current cart, quantities, revision and total in paise.',
    inputSchema: z.object({}).strict(), outputSchema: cartSchema,
  },
  preview_order: {
    description: 'Preview current cart. Show the total and ask for confirmation. If requiresSecondConfirmation, after first approval call preview_order with acknowledgeId set to the initial confirmationId, then ask again before placement.',
    inputSchema: z.object({ acknowledgeId: z.string().uuid().optional() }).strict(),
    outputSchema: preview,
  },
  place_order: {
    description: 'Place a simulated order only after explicit user approval of this exact preview. Pass the latest usable confirmationId.',
    inputSchema: z.object({ confirmationId: z.string().uuid() }).strict(), outputSchema: order,
  },
  track_order: {
    description: 'Get your order and its simulated status timeline.',
    inputSchema: orderInput, outputSchema: order,
  },
  cancel_order: {
    description: 'Cancel your order before preparation begins.',
    inputSchema: orderInput, outputSchema: order,
  },
};

export type ToolName = keyof typeof definitions;
export type Cart = z.infer<typeof cartSchema>;
export type Dish = z.infer<typeof dish>;
export type Restaurant = z.infer<typeof restaurant>;
export type Preview = z.infer<typeof preview>;
export type Order = z.infer<typeof order>;
export type Search = z.infer<typeof search>;
export type Change = z.infer<typeof change>;
export type Restrictions = z.infer<typeof restrictions>;
export type Diet = z.infer<typeof diet>;
