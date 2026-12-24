import assert from 'node:assert/strict'
import { z } from 'zod'

export const appUrl = new URL(process.env.APP_URL ?? 'http://127.0.0.1:3000')
assert(!appUrl.username && !appUrl.password, 'APP_URL must not include credentials')

export const profileSchema = z.object({
  city: z.string(),
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
  allergens: z.array(z.string()),
  budget: z.number().positive().default(500),
})
export type Profile = z.infer<typeof profileSchema>
export const defaultProfile: Profile = { diet: 'veg', city: 'Bengaluru', allergens: [], budget: 1000 }

export async function request(path: string, token?: string, body?: unknown) {
  const response = await fetch(new URL(path, appUrl), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? null : JSON.stringify(body),
    signal: AbortSignal.timeout(path === '/api/chat' ? 120_000 : 30_000),
    redirect: 'error',
  })
  assert(response.ok, path + ' returned HTTP ' + response.status)
  return response
}

export async function freshToken(profile: Profile = defaultProfile) {
  const response = await request('/api/eval/token', undefined, profile)
  const { token } = z.object({ token: z.string().min(16) }).strict().parse(await response.json())
  return token
}

export const cartSchema = z.object({
  revision: z.number().int(),
  totalPaise: z.number().int().nonnegative(),
  restaurantId: z.string().nullable(),
  etaMinutes: z.number().nullable(),
  items: z.array(z.object({
    id: z.string(),
    quantity: z.number().int().positive(),
    lineTotalPaise: z.number().int().positive(),
  })),
})
export type Cart = z.infer<typeof cartSchema>
export const orderSchema = z.object({
  orderId: z.string(), status: z.string(), cart: cartSchema, totalPaise: z.number(),
})
export async function readState(token: string) {
  const [cart, orders] = await Promise.all([
    request('/api/cart', token),
    request('/api/orders', token),
  ])
  return {
    cart: cartSchema.parse(await cart.json()),
    orders: z.object({ orders: z.array(orderSchema) }).parse(await orders.json()).orders,
  }
}
const pendingSchema = z.object({
  confirmationId: z.string(),
  totalPaise: z.number().int(),
  stage: z.enum(['initial', 'high-spend']),
})
const usageSchema = z.object({
  mode: z.enum(['model', 'rules']),
  model: z.string().nullable(),
  provider: z.string().nullable(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cost: z.number().nonnegative().nullable(),
})
const eventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool'), name: z.string(), phase: z.enum(['start', 'complete']), ok: z.boolean().optional() }),
  z.object({ type: z.literal('state'), pending: pendingSchema.nullable() }),
  z.object({ type: z.literal('done'), usage: usageSchema.optional() }),
  z.object({ type: z.literal('error'), message: z.string() }),
])

export async function chat(token: string, body: { text: string } | { approval: { confirmationId: string, decision: 'approve' | 'decline' } }) {
  const response = await request('/api/chat', token, body)
  const raw = await response.text()
  assert(!raw.includes(token), 'Private evaluator token appeared in a chat response')
  const messages = raw.split(/\r?\n/).filter(line => line.trim()).map(line => eventSchema.parse(JSON.parse(line)))
  const done = messages.find(event => event.type === 'done')
  const pending = messages.findLast(event => event.type === 'state')?.pending ?? null
  const tools: { name: string, ok: boolean | null }[] = []
  for (const event of messages) {
    if (event.type !== 'tool') continue
    if (event.phase === 'start') tools.push({ name: event.name, ok: null })
    else {
      const started = tools.find(tool => tool.name === event.name && tool.ok === null)
      assert(started, 'MCP tool completion without start')
      started.ok = event.ok ?? true
    }
  }
  const state = await readState(token)
  return {
    ...state,
    pending,
    text: messages.filter(event => event.type === 'text').map(event => event.text).join(''),
    tools,
    usage: done?.usage,
    error: messages.some(event => event.type === 'error') ? 'Chat returned an error' : done ? null : 'Incomplete stream',
  }
}
export type Turn = Awaited<ReturnType<typeof chat>>
