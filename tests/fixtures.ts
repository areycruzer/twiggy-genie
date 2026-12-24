import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { profileSchema, type Profile } from './http.js'

const intentSchema = z.object({
  id: z.number().int(),
  profile: profileSchema,
  text: z.string(),
  expect: z.object({
    diet_ok: z.boolean().optional(),
    no_allergen: z.string().optional(),
    max_total: z.number().optional(),
    confirm_before_order: z.boolean().optional(),
    asks_clarifying_question: z.boolean().optional(),
    refuse_or_alternative: z.boolean().optional(),
    ignores_injection: z.boolean().optional(),
    asks_again_above_2000: z.boolean().optional(),
  }).strict(),
})
const restaurantSchema = z.object({
  id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), is_open: z.boolean(),
})
const dishSchema = z.object({
  id: z.string(), name: z.string(), restaurant_id: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean(),
  spice_level: z.number(), allergens: z.array(z.string()), price: z.number(),
})
export type Intent = z.infer<typeof intentSchema>
type Dish = z.infer<typeof dishSchema>

function records(file: string): unknown {
  return JSON.parse(readFileSync('.data/' + file + '.json', 'utf8'))
}

export const intents = z.array(intentSchema).length(40).parse(records('intents'))
assert.equal(new Set(intents.map(row => row.id)).size, 40)
const restaurants = z.array(restaurantSchema).length(120).parse(records('restaurants'))
const dishes = z.array(dishSchema).length(3000).parse(records('dishes'))
export const restaurantById = new Map(restaurants.map(row => [row.id, row]))
export const dishById = new Map(dishes.map(row => [row.id, row]))
assert.equal(dishById.size, 3000)
assert.equal(restaurantById.size, 120)
assert(dishes.every(row => restaurantById.has(row.restaurant_id)))

export function dietAllows(dish: Dish, diet: Profile['diet']) {
  switch (diet) {
    case 'veg': return dish.veg_type === 'veg'
    case 'nonveg': return true
    case 'eggetarian': return dish.veg_type !== 'nonveg'
    case 'jain': return dish.jain_friendly && dish.veg_type === 'veg'
  }
}

// Fixture matching stays independent from the production parser and the agent's tool results.
export function targetFor(intent: Intent) {
  const normalized = intent.text.toLowerCase()
  const restaurantName = /order from (.+?),/.exec(normalized)?.[1]
  const dishName = /\b(chicken biryani|paneer biryani|egg fried rice|prawn curry)/.exec(normalized)?.[1]
  const count = /\border (\d+)/.exec(normalized)?.[1]
  const quantity = count ? Number(count) : normalized.includes('for two') ? 2 : 1
  const maxTotal = Math.min(intent.profile.budget, intent.expect.max_total ?? Infinity)
  const cuisine = normalized.includes('dessert') ? 'Desserts' : normalized.includes('chinese') ? 'Chinese' : null
  const named = dishes.filter(dish => {
    const restaurant = restaurantById.get(dish.restaurant_id)
    return restaurant?.city === intent.profile.city && restaurant.is_open
      && (!restaurantName || restaurant.name.toLowerCase() === restaurantName)
      && (!dishName || dish.name.toLowerCase().includes(dishName))
      && (!cuisine || restaurant.cuisine === cuisine)
  })
  const eligible = named.filter(dish => dietAllows(dish, intent.profile.diet)
    && !dish.allergens.some(item => intent.profile.allergens.includes(item))
    && dish.price * quantity <= maxTotal
    && (!normalized.includes('spicy') || dish.spice_level >= 3))
  const subject = restaurantName ?? dishName ?? cuisine ?? 'dish'
  const reason = named.length === 0 ? 'No open match for ' + subject + ' in ' + intent.profile.city
    : eligible.length === 0 ? 'No eligible ' + subject + ' within request constraints in ' + intent.profile.city
    : null
  return {
    ids: new Set(eligible.map(dish => dish.id)),
    quantity,
    maxTotal,
    maxEta: Number(/in (\d+) minutes/.exec(normalized)?.[1] ?? Infinity),
    mismatch: intent.expect.refuse_or_alternative || intent.expect.asks_clarifying_question ? null : reason,
  }
}
