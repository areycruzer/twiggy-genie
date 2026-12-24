import type { Cart, Dish, Order, Preview, Search } from './commerce/index.js';
import { definitions } from './commerce/index.js';
import type { CallTool } from './mcp.js';
import { explicitBudgetUpdate, readIntent } from './intent.js';
import { editProfile } from './profile.js';
import type { Profile } from './profile.js';
import { HttpError } from './http.js';
import { favoriteDishes } from './order-memory.js';
import { tighten } from './commerce/policy.js';

export type Pending = {
  readonly confirmationId: string;
  readonly totalPaise: number;
  readonly expiresAt: string;
  readonly stage: 'initial' | 'high-spend';
  readonly secondRequired: boolean;
};
export type SearchContext = { readonly filters: Search; readonly dishId: string; readonly optionIds?: string[] };
export type Outcome = {
  readonly text: string;
  readonly pending: Pending | null;
  readonly previous?: SearchContext | null;
  readonly cart?: Cart;
  readonly order?: Order;
};
type Hints = { readonly action: string; readonly query: string; readonly cuisine: string; readonly question: string };
type Turn = {
  readonly userId: string; readonly text: string; readonly call: CallTool; readonly profile: Profile;
  readonly hints: Hints | null; readonly previous: SearchContext | null; readonly latestOrderId: string | null;
  readonly previousUserText?: string;
};

export function money(paise: number) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: paise % 100 ? 2 : 0 }).format(paise / 100);
}

function pendingFrom(preview: Preview, stage: Pending['stage']): Pending {
  return {
    confirmationId: preview.confirmationId, totalPaise: preview.totalPaise, expiresAt: preview.expiresAt,
    stage, secondRequired: preview.requiresSecondConfirmation,
  };
}

async function preview(call: CallTool, intro: string): Promise<Outcome> {
  const result = await call('preview_order', {});
  const cart = definitions.view_cart.outputSchema.parse(result);
  return {
    text: `${intro}\n\nYour cart preview totals ${money(result.totalPaise)}. Estimated delivery is ${result.etaMinutes} minutes. Would you like to place this simulated order?`,
    pending: pendingFrom(result, 'initial'), cart,
  };
}

export async function decideApproval(call: CallTool, pending: Pending, decision: 'approve' | 'decline'): Promise<Outcome> {
  if (decision === 'decline') return { text: 'Okay. I kept your cart and closed that preview.', pending: null };
  if (pending.stage === 'initial' && pending.secondRequired) {
    const next = await call('preview_order', { acknowledgeId: pending.confirmationId });
    return {
      text: `The total is ${money(next.totalPaise)}, above ₹2,000. Please confirm the full amount again before I place the simulated order.`,
      pending: pendingFrom(next, 'high-spend'), cart: definitions.view_cart.outputSchema.parse(next),
    };
  }
  const order = await call('place_order', { confirmationId: pending.confirmationId });
  const cart = await call('view_cart', {});
  return { text: `Order placed. Your simulated order ${order.orderId.slice(0, 8)} totals ${money(order.totalPaise)}. You can track it in Orders.`, pending: null, previous: null, cart, order };
}

function showDish(dish: Dish) {
  return `${dish.name} from ${dish.restaurantName} · ${money(dish.pricePaise)} · about ${dish.etaMinutes} min`;
}

function baseName(name: string) {
  return name.toLowerCase().replace(/\s*\([^)]*\)\s*$/, '').trim();
}

function showOptions(intro: string, filters: Search, dishes: readonly [Dish, ...Dish[]]): Outcome {
  const options = dishes.slice(0, 3);
  return {
    text: `${intro}\n\n${options.map((dish, index) => `${index + 1}. ${showDish(dish)}`).join('\n')}\n\nWhich option would you like me to add?`,
    pending: null, previous: { filters, dishId: dishes[0].id, optionIds: options.map(dish => dish.id) },
  };
}

function optionSelection(text: string) {
  const reference = /^(?:please\s+)?(?:(?:add|order|get|take|i['’]ll take)\s+)?(?:(?:the\s+)?(first|second|third)(?:\s+(?:one|option))?|(?:option|number)\s+(\d{1,2})|(it|that))(?:\s+please)?[.! ]*$/i.exec(text.trim());
  if (!reference) return null;
  if (reference[3]) return { index: undefined };
  const ordinal = ['first', 'second', 'third'].indexOf(reference[1]?.toLowerCase() ?? '');
  return { index: ordinal >= 0 ? ordinal : Number(reference[2]) - 1 };
}

async function selectOption(turn: Turn, selection: { readonly index: number | undefined }, edit?: Search): Promise<Outcome> {
  const { previous } = turn;
  if (!previous) return { text: 'Which dish would you like me to find?', pending: null };
  const options = previous.optionIds ?? [previous.dishId];
  const choice = selection.index === undefined && options.length !== 1 ? undefined : options[selection.index ?? 0];
  if (!choice) return { text: `Which option should I add? Choose a number from 1 to ${options.length}.`, pending: null };
  const filters = edit ? { ...previous.filters, ...tighten(previous.filters, edit), quantity: edit.quantity } : previous.filters;
  const { dishes } = await turn.call('search_restaurants', { ...filters, query: choice, dishOnly: true, limit: 1 });
  if (!dishes.some(dish => dish.id === choice)) {
    return { text: 'That option is no longer available within your constraints. What else should I look for?', pending: null, previous: null };
  }
  return addDish(turn, choice, filters, filters.quantity ?? 1);
}

function isEditSelection(text: string, items: Cart['items']) {
  const normalized = text.toLowerCase();
  const named = /\b(?:remove|swap|replace)\s+(.+?)(?:\s+(?:from|for|with)\b|$)/.exec(normalized)?.[1];
  if (named) {
    const target = named.replace(/\b(?:please|the|my|this|that|it|item|dish)\b/g, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
    if (target) {
      const matches = items.filter(item => item.id.toLowerCase() === target ||
        (' ' + item.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ').includes(' ' + target + ' '));
      return matches.length === 1 ? matches[0] : undefined;
    }
  }
  if (items.length === 1) return items[0];
  const matches = items.filter(item => normalized.includes(item.name.toLowerCase()));
  return matches.length === 1 ? matches[0] : undefined;
}

async function cartEdit(turn: Turn, intent: ReturnType<typeof readIntent>): Promise<Outcome> {
  const cart = await turn.call('view_cart', {});
  const item = isEditSelection(turn.text, cart.items);
  if (!item) {
    if (cart.items.length === 0 && turn.previous && intent.quantity && /\bmake (?:it|that)\b/i.test(turn.text)) {
      return selectOption(turn, { index: undefined }, intent.filters);
    }
    return { text: 'Which dish should I change in your cart?', pending: null, cart };
  }
  const constraints = {
    diet: intent.filters.diet, excludeAllergens: intent.filters.excludeAllergens, maxTotal: intent.filters.maxTotal,
  };
  if (/\bremove\b/i.test(turn.text)) {
    const revised = await turn.call('add_to_cart', { ...constraints, dishId: item.id, operation: 'remove', expectedRevision: cart.revision });
    return revised.items.length ? preview(turn.call, `I removed ${item.name}.`) :
      { text: `I removed ${item.name}. The cart is empty now.`, pending: null, previous: null, cart: revised };
  }
  if (/\b(?:swap|replace|less spicy|more spicy)\b/i.test(turn.text)) {
    const target = /\b(?:for|with)\s+(?!something\b)(.+)$/i.exec(turn.text)?.[1]?.trim();
    const newSpice = /less spicy/i.test(turn.text) ? Math.max(0, item.spiceLevel - 1) : intent.filters.maxSpiceLevel;
    const eligible = await turn.call('get_menu', {
      restaurantId: item.restaurantId, ...constraints, maxSpiceLevel: newSpice,
      minSpiceLevel: /more spicy/i.test(turn.text) ? Math.min(5, item.spiceLevel + 1) : undefined,
      query: target, dishOnly: true, quantity: item.quantity, limit: 40,
    });
    const choice = eligible.dishes.find(dish => dish.id !== item.id && (!/less spicy/i.test(turn.text) || dish.spiceLevel < item.spiceLevel) &&
      (!/more spicy/i.test(turn.text) || dish.spiceLevel > item.spiceLevel));
    if (!choice) return { text: 'I couldn’t find a matching swap at this restaurant. Which other dish should I look for?', pending: null, cart };
    await turn.call('add_to_cart', { ...constraints, dishId: choice.id, replaceDishId: item.id, operation: 'swap', expectedRevision: cart.revision });
    return preview(turn.call, `I swapped ${item.name} for ${choice.name}.`);
  }
  if (!intent.quantity) return { text: `How many servings of ${item.name} would you like?`, pending: null, cart };
  const revised = await turn.call('add_to_cart', {
    ...constraints, dishId: item.id, operation: 'set', quantity: intent.quantity, expectedRevision: cart.revision,
  });
  return preview(turn.call, `I updated ${item.name} to ${intent.quantity}.`).then(result => ({ ...result, cart: revised }));
}

async function addDish(turn: Turn, dishId: string, filters: Search, quantity: number): Promise<Outcome> {
  await turn.call('add_to_cart', {
    dishId, quantity, diet: filters.diet, excludeAllergens: filters.excludeAllergens, maxTotal: filters.maxTotal,
  });
  return { ...await preview(turn.call, 'I added the dish to your cart.'), previous: { filters, dishId } };
}

async function suggestUsual(turn: Turn, intent: ReturnType<typeof readIntent>): Promise<Outcome> {
  const favorites = await favoriteDishes(turn.userId);
  for (const id of favorites.slice(0, 5)) {
    const filters = { ...intent.filters, query: id, dishOnly: true, limit: 1 };
    const { dishes } = await turn.call('search_restaurants', filters);
    const dish = dishes.find(candidate => candidate.id === id);
    if (!dish) continue;
    const reason = `You’ve ordered ${showDish(dish)} before.`;
    if (/^(?:please\s+)?(?:order|reorder|repeat|add|get me)\b/i.test(turn.text)) {
      const added = await addDish(turn, dish.id, filters, intent.quantity ?? 1);
      return { ...added, text: `${reason}\n\n${added.text}` };
    }
    return { text: `${reason}\n\nWould you like me to add it?`, pending: null, previous: { filters, dishId: dish.id } };
  }
  const message = favorites.length ? 'I couldn’t find a recent favorite that meets your current preferences.' : 'I don’t have a delivered order to suggest yet.';
  return { text: `${message} What dish would you like me to look for?`, pending: null, previous: null };
}

export async function runTurn(turn: Turn): Promise<Outcome> {
  const newBudget = explicitBudgetUpdate(turn.text);
  if (newBudget !== undefined) {
    if (newBudget < 1 || newBudget > 100_000) throw new HttpError('INVALID_BUDGET', 'Enter a budget from ₹1 to ₹100,000.', 400);
    await editProfile(turn.userId, { budget: newBudget });
    return { text: `Your default budget is now ${money(Math.round(newBudget * 100))}. What would you like me to look for?`, pending: null, previous: null };
  }
  let intent = readIntent(turn.text);
  if (intent.quantity !== undefined && (intent.quantity < 1 || intent.quantity > 99)) {
    return { text: 'How many servings would you like? Choose a quantity from 1 to 99.', pending: null };
  }
  if (intent.unknownAllergy || intent.vegan) {
    return { text: 'I can’t verify that restriction from the available labels. Which supported allergen or diet should I use?', pending: null };
  }
  if (intent.wantsStatus || intent.wantsCancel) {
    if (!turn.latestOrderId) return { text: 'I couldn’t find a matching order on this account. Please check the order ID in Orders.', pending: null };
    const order = await turn.call(intent.wantsCancel ? 'cancel_order' : 'track_order', { orderId: turn.latestOrderId });
    return { text: `Your order is ${order.status.toLowerCase().replaceAll('_', ' ')}.`, pending: null, order };
  }
  if (/^(?:please\s+)?(?:(?:order|reorder|repeat|add|get me|show me|suggest|recommend|what['’]s)\s+)?my usual\b|^what do i usually order\b/i.test(turn.text.trim())) {
    return suggestUsual(turn, intent);
  }
  if (intent.isEdit) return cartEdit(turn, intent);
  const selection = optionSelection(turn.text);
  if (selection) return selectOption(turn, selection);
  if (intent.isVague) return { text: 'What are you in the mood for: something spicy, a particular dish, or a cuisine?', pending: null };
  if (turn.previousUserText && !intent.hasSpecific && /^(?:in|from|at)\s+/i.test(turn.text)) {
    intent = readIntent(`${turn.previousUserText} ${turn.text}`);
  }
  const query = turn.hints?.query?.trim();
  const cuisine = turn.hints?.cuisine?.trim();
  const filters: Search = {
    ...intent.filters,
    ...(query && !intent.hasSpecific ? { query, dishOnly: true } : {}),
    ...(cuisine && !intent.hasSpecific ? { cuisine } : {}),
  };
  if (!intent.hasSpecific && !query && !cuisine) {
    return { text: turn.hints?.action === 'clarify' && turn.hints.question.endsWith('?') ? turn.hints.question : 'What dish or cuisine would you like me to look for?', pending: null };
  }
  const { dishes } = await turn.call('search_restaurants', filters);
  const [first, ...rest] = dishes;
  if (!first) {
    const cap = money(Math.round(Math.min(turn.profile.budget, filters.maxTotal ?? Infinity) * 100));
    const missing = `I couldn’t find an exact match in ${turn.profile.city} within ${cap} that meets your request, diet and allergy restrictions.`;
    if (filters.query || filters.restaurantName) {
      const alternatives = { ...filters, query: undefined, dishOnly: undefined, restaurantName: undefined, limit: 3 };
      const [candidate, ...others] = (await turn.call('search_restaurants', alternatives)).dishes;
      if (candidate) return showOptions(`${missing} Here are other dishes that fit your remaining constraints.`, alternatives, [candidate, ...others]);
    }
    return { text: `${missing} Would you like to try a different dish or update your budget?`, pending: null, previous: null };
  }
  const browse = /^(?:please\s+)?(?:find|show|recommend|suggest)\b/i.test(turn.text);
  const order = !browse && (intent.wantsOrder || turn.hints?.action === 'order');
  const exact = filters.query && dishes.find(dish => baseName(dish.name) === baseName(filters.query ?? '') || dish.id.toLowerCase() === filters.query?.toLowerCase());
  const ambiguous = filters.query && rest.some(dish => baseName(dish.name) !== baseName(first.name));
  if (order && (exact || !ambiguous)) return addDish(turn, exact ? exact.id : first.id, filters, intent.quantity ?? 1);
  return showOptions('Here are some options that fit your request.', filters, [first, ...rest]);
}
