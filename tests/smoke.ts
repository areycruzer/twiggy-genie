import assert from 'node:assert/strict'
import { z } from 'zod'
import { appUrl, freshToken, cartSchema, orderSchema, readState } from './http.js'
import { openMcp } from './mcp.js'

const token = await freshToken()
const { client, tools, call } = await openMcp(token)
try {
  const required = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']
  for (const name of required) {
    const tool = tools.find(item => item.name === name)
    assert(tool?.inputSchema && tool.outputSchema, 'Missing typed tool ' + name)
  }
  const catalog = z.object({ dishes: z.array(z.object({ id: z.string() })) })
  const search = catalog.parse(await call('search_restaurants', { restaurantId: 'R001', limit: 100 }))
  assert(search.dishes.some(dish => dish.id === 'D0001'))
  const menu = catalog.parse(await call('get_menu', { restaurantId: 'R001' }))
  assert(menu.dishes.some(dish => dish.id === 'D0001'))
  await call('add_to_cart', { dishId: 'D0001' })
  const cart = cartSchema.parse(await call('view_cart'))
  assert.equal(cart.totalPaise, 34300)
  const { confirmationId } = z.object({ confirmationId: z.string() }).parse(await call('preview_order'))
  assert.equal((await readState(token)).orders.length, 0)
  const order = orderSchema.parse(await call('place_order', { confirmationId }))
  const tracked = orderSchema.parse(await call('track_order', { orderId: order.orderId }))
  assert.equal(tracked.cart.items.at(0)?.id, 'D0001')
  const cancelled = orderSchema.parse(await call('cancel_order', { orderId: order.orderId }))
  assert.equal(cancelled.status, 'CANCELLED')
  console.log(JSON.stringify({ origin: appUrl.origin, tools: required, cartTotalPaise: cart.totalPaise, status: cancelled.status }))
} finally {
  await client.close()
}
