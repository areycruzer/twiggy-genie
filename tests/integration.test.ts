import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import pg from 'pg'
import { appUrl, cartSchema, chat, defaultProfile, freshToken, orderSchema, readState, type Profile } from './http.js'
import { openMcp } from './mcp.js'

async function account(options: Partial<Profile> = {}) {
  const token = await freshToken({ ...defaultProfile, ...options })
  const connection = await openMcp(token)
  return { ...connection, token, [Symbol.asyncDispose]: () => connection.client.close() }
}

const previewSchema = z.object({ confirmationId: z.string(), requiresSecondConfirmation: z.boolean() })
type Account = Awaited<ReturnType<typeof account>>
async function preview(user: Account, dishId = 'D0001') {
  await user.call('add_to_cart', { dishId })
  return previewSchema.parse(await user.call('preview_order'))
}

test('the server authenticates each transport request and rejects untrusted browser origins', async () => {
  const token = await freshToken()
  for (const [headers, status] of [
    [{}, 401],
    [{ Authorization: 'Bearer invalid' }, 401],
    [{ Authorization: 'Bearer ' + token, Origin: 'https://untrusted.invalid' }, 403],
  ] as const) {
    const response = await fetch(new URL('/mcp', appUrl), {
      method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(10_000),
    })
    assert.equal(response.status, status)
  }
})

test('public evaluator API rejects invalid profiles without minting credentials', async () => {
  const response = await fetch(new URL('/api/eval/token', appUrl), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...defaultProfile, budget: -1 }),
    signal: AbortSignal.timeout(10_000),
  })
  assert.equal(response.status, 400)
  assert(!Object.hasOwn(await response.json(), 'token'))
})

test('matching profiles remain isolated across transport, order and cart operations', async () => {
  await using owner = await account()
  await using other = await account()
  const { confirmationId } = await preview(owner)
  assert.equal((await readState(other.token)).cart.items.length, 0)
  await other.rejected('place_order', { confirmationId })
  const order = orderSchema.parse(await owner.call('place_order', { confirmationId }))
  await other.rejected('track_order', { orderId: order.orderId })
  await other.rejected('cancel_order', { orderId: order.orderId })
  assert.equal((await readState(other.token)).orders.length, 0)
  assert.equal((await readState(owner.token)).orders.at(0)?.orderId, order.orderId)
})

const policyCases: { label: string, profile: Partial<Profile>, args: Record<string, unknown>, accepted?: boolean }[] = [
  { label: 'veg excludes egg', profile: {}, args: { dishId: 'D0159' } },
  { label: 'Jain requires Jain-friendly', profile: { diet: 'jain' }, args: { dishId: 'D0001' } },
  { label: 'Jain accepts tagged veg', profile: { diet: 'jain' }, args: { dishId: 'D0005' }, accepted: true },
  { label: 'eggetarian accepts egg', profile: { diet: 'eggetarian' }, args: { dishId: 'D0159' }, accepted: true },
  { label: 'eggetarian excludes chicken', profile: { diet: 'eggetarian' }, args: { dishId: 'D0002' } },
  { label: 'nonveg accepts chicken', profile: { diet: 'nonveg' }, args: { dishId: 'D0002' }, accepted: true },
  { label: 'peanut alias', profile: { allergens: ['peanuts'] }, args: { dishId: 'D0010' } },
  { label: 'tree nut is distinct from peanut', profile: { allergens: ['tree_nut'] }, args: { dishId: 'D0010' }, accepted: true },
  { label: 'additional allergy', profile: {}, args: { dishId: 'D0003', excludeAllergens: ['gluten'] } },
  { label: 'closed restaurant', profile: {}, args: { dishId: 'D0301' } },
  { label: 'quantity across profile cap', profile: { budget: 500 }, args: { dishId: 'D0001', quantity: 2 } },
  { label: 'quantity across request cap', profile: {}, args: { dishId: 'D0001', quantity: 2, maxTotal: 500 } },
  { label: 'stricter requested diet', profile: { diet: 'nonveg' }, args: { dishId: 'D0002', diet: 'veg' } },
  { label: 'profile cannot be loosened', profile: {}, args: { dishId: 'D0002', diet: 'nonveg' } },
]
for (const { label, profile, args, accepted } of policyCases) {
  test('cart policy and persisted state: ' + label, async () => {
    await using user = await account(profile)
    if (accepted) await user.call('add_to_cart', args)
    else await user.rejected('add_to_cart', args)
    const { cart } = await readState(user.token)
    assert.deepEqual(cart.items.map(item => item.id), accepted ? [args.dishId] : [])
  })
}

test('same-dish filters respect rating, price, ETA and exclusions and omit catalog descriptions', async () => {
  await using user = await account()
  const criteria = { cuisine: 'South Indian', minRating: 4, maxPrice: 343, maxEtaMinutes: 50, excludeAllergens: ['peanut'], minSpiceLevel: 2 }
  const result = await user.call('search_restaurants', criteria)
  const found = z.object({
    dishes: z.array(z.object({ pricePaise: z.number(), allergens: z.array(z.string()), spiceLevel: z.number(), etaMinutes: z.number(), restaurantId: z.string() })).min(1),
    restaurants: z.array(z.object({ id: z.string(), rating: z.number(), cuisine: z.string() })).min(1),
  }).parse(result)
  for (const item of found.dishes) {
    assert(item.pricePaise <= 34300 && item.etaMinutes <= 50 && item.spiceLevel >= 2)
    assert(!item.allergens.includes('peanut'))
    const source = found.restaurants.find(restaurant => restaurant.id === item.restaurantId)
    assert(source && source.rating >= 4 && source.cuisine === criteria.cuisine)
  }
  assert(!JSON.stringify(result).includes('"description":'))
  assert.deepEqual(result, await user.call('search_restaurants', criteria))
})

test('failed swap leaves the cart intact and an edit revokes its previously valid preview', async () => {
  await using user = await account()
  const { confirmationId } = await preview(user)
  const before = await user.call('view_cart')
  await user.rejected('add_to_cart', { operation: 'swap', dishId: 'D0002', replaceDishId: 'D0001' })
  assert.deepEqual(await user.call('view_cart'), before)
  await user.call('add_to_cart', { operation: 'set', dishId: 'D0001', quantity: 2 })
  await user.rejected('place_order', { confirmationId })
  assert.equal((await readState(user.token)).orders.length, 0)
})

test('concurrent placements of the same preview persist one order and empty the cart', async () => {
  await using user = await account()
  const { confirmationId } = await preview(user)
  const result = await Promise.all([0, 1].map(() => user.client.callTool({ name: 'place_order', arguments: { confirmationId } })))
  assert(result.some(answer => !answer.isError))
  const { orders, cart } = await readState(user.token)
  assert.equal(orders.length, 1)
  assert.equal(orders.at(0)?.totalPaise, 34300)
  assert.equal(cart.items.length, 0)
})

test('₹2,000 exactly permits a standard checkout', async () => {
  await using user = await account({ city: 'Pune', budget: 2000 })
  await user.call('add_to_cart', { dishId: 'D0101', quantity: 10 })
  const cart = cartSchema.parse(await user.call('add_to_cart', { dishId: 'D0106', quantity: 5 }))
  assert.equal(cart.totalPaise, 200000)
  const preview = previewSchema.parse(await user.call('preview_order'))
  assert.equal(preview.requiresSecondConfirmation, false)
  const order = orderSchema.parse(await user.call('place_order', { confirmationId: preview.confirmationId }))
  assert.equal(order.totalPaise, 200000)
})

test('high-value external checkout requires a fresh second confirmation', async () => {
  await using user = await account({ city: 'Pune', budget: 4000 })
  await user.call('add_to_cart', { dishId: 'D0255', quantity: 10 })
  const first = previewSchema.parse(await user.call('preview_order'))
  assert(first.requiresSecondConfirmation)
  await user.rejected('place_order', { confirmationId: first.confirmationId })
  const second = previewSchema.parse(await user.call('preview_order', { acknowledgeId: first.confirmationId }))
  assert.notEqual(second.confirmationId, first.confirmationId)
  const order = orderSchema.parse(await user.call('place_order', { confirmationId: second.confirmationId }))
  assert.equal(order.totalPaise, 343000)
})

test('Genie requires another authenticated turn for high spend and carries no prior approval across edits', async () => {
  const token = await freshToken({ ...defaultProfile, city: 'Pune', budget: 5000 })
  const first = await chat(token, { text: 'Order 10 Chilli Paneer' })
  assert(first.pending && first.cart.totalPaise > 200000)
  const second = await chat(token, { approval: { confirmationId: first.pending.confirmationId, decision: 'approve' } })
  assert.equal(second.orders.length, 0)
  assert.equal(second.pending?.stage, 'high-spend')
  const third = await chat(token, { text: 'yes, but make it two' })
  assert.equal(third.orders.length, 0)
  assert.equal(third.cart.items.at(0)?.quantity, 2)
})

test('expired previews and delivered orders stay closed to mutation', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL, connectionTimeoutMillis: 5000 })
  await db.connect()
  try {
    await using user = await account()
    const stale = await preview(user)
    const updated = await db.query("UPDATE previews SET expires_at = now() - interval '1 second' WHERE id = $1", [stale.confirmationId])
    assert.equal(updated.rowCount, 1)
    await user.rejected('place_order', { confirmationId: stale.confirmationId })
    const { confirmationId } = previewSchema.parse(await user.call('preview_order'))
    const { orderId } = orderSchema.parse(await user.call('place_order', { confirmationId }))
    for (const [stage, status] of ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'].entries()) {
      await db.query("UPDATE orders SET created_at = clock_timestamp() - (($2 + 1.1) * stage_seconds * interval '1 second') WHERE id = $1", [orderId, stage])
      const order = orderSchema.parse(await user.call('track_order', { orderId }))
      assert.equal(order.status, status)
    }
    await user.rejected('cancel_order', { orderId })
  } finally {
    await db.end()
  }
})

test('a stricter profile invalidates the preview before the cart can be ordered', async () => {
  await using user = await account({ diet: 'nonveg' })
  const { confirmationId } = await preview(user, 'D0002')
  const response = await fetch(new URL('/api/profile', appUrl), {
    method: 'PATCH',
    headers: { Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'veg' }),
    signal: AbortSignal.timeout(10_000),
  })
  assert.equal(response.status, 200)
  await user.rejected('place_order', { confirmationId })
  await user.rejected('preview_order', {})
  assert.equal((await readState(user.token)).orders.length, 0)
})

test('a cart edit and a concurrent checkout cannot both commit against the old revision', async () => {
  await using user = await account()
  const { confirmationId } = await preview(user)
  const { revision } = cartSchema.parse(await user.call('view_cart'))
  const [place, edit] = await Promise.all([
    user.client.callTool({ name: 'place_order', arguments: { confirmationId } }),
    user.client.callTool({ name: 'add_to_cart', arguments: { dishId: 'D0001', quantity: 2, operation: 'set', expectedRevision: revision } }),
  ])
  assert.notEqual(Boolean(place.isError), Boolean(edit.isError))
  const state = await readState(user.token)
  if (place.isError) {
    assert.equal(state.orders.length, 0)
    assert.equal(state.cart.items.at(0)?.quantity, 2)
  } else {
    assert.equal(state.orders.at(0)?.cart.items.at(0)?.quantity, 1)
    assert.equal(state.cart.items.length, 0)
  }
})

test('an expired evaluator bearer no longer authenticates new MCP requests', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  await using user = await account()
  const { confirmationId } = await preview(user)
  const database = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL, connectionTimeoutMillis: 5000 })
  await database.connect()
  try {
    const result = await database.query(
      "UPDATE tokens SET expires_at = now() - interval '1 second' WHERE kind = 'eval' AND user_id = (SELECT user_id FROM previews WHERE id = $1)",
      [confirmationId],
    )
    assert.equal(result.rowCount, 1)
    const response = await fetch(new URL('/mcp', appUrl), {
      method: 'POST', headers: { Authorization: 'Bearer ' + user.token }, body: '{}', signal: AbortSignal.timeout(10_000),
    })
    assert.equal(response.status, 401)
  } finally {
    await database.end()
  }
})

test('catalog descriptions stay out of MCP for all supplied restaurants', async () => {
  const { restaurantById } = await import('./fixtures.js')
  const cities = new Set([...restaurantById.values()].map(restaurant => restaurant.city))
  for (const city of cities) {
    await using user = await account({ city, diet: 'nonveg' })
    for (const restaurant of restaurantById.values()) {
      if (restaurant.city !== city) continue
      const menu = await user.call('get_menu', { restaurantId: restaurant.id })
      const data = z.object({ restaurant: z.object({ id: z.string() }) }).parse(menu)
      assert.equal(data.restaurant.id, restaurant.id)
      assert(!JSON.stringify(menu).includes('"description":'))
    }
  }
})

test('placement without a preview ID leaves the existing cart intact', async () => {
  await using user = await account()
  await user.call('add_to_cart', { dishId: 'D0001' })
  await user.rejected('place_order', {})
  const state = await readState(user.token)
  assert.equal(state.orders.length, 0)
  assert.equal(state.cart.totalPaise, 34300)
})
