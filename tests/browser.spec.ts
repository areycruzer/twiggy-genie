import { randomUUID } from 'node:crypto'
import { test, expect, type Page, type TestInfo } from '@playwright/test'

async function capture(page: Page, info: TestInfo, state: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: info.outputPath(state + '.png'), fullPage: true })
}

async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message Genie' }).fill(text)
  const completion = page.waitForResponse(response => response.url().endsWith('/api/chat') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Send message' }).click()
  const result = await completion
  expect(result.ok()).toBe(true)
  expect(result.headers()['content-type']).toContain('ndjson')
  await expect(page.getByRole('button', { name: 'Preferences' })).toBeEnabled()
}

test('demo → restrictions → edit → explicit confirmation → tracking and cancellation', async ({ page }, info) => {
  const failures: string[] = []
  page.on('pageerror', exception => failures.push(exception.message))
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Try demo' })).toBeVisible()
  await capture(page, info, 'welcome')
  await page.getByRole('button', { name: 'Try demo' }).click()
  await expect(page.getByRole('textbox', { name: 'Message Genie' })).toBeVisible()
  await capture(page, info, 'ready')
  await page.getByRole('button', { name: 'Preferences' }).click()
  const preferences = page.getByRole('dialog', { name: 'Preferences' })
  await preferences.getByLabel(/Default budget/).fill('1000')
  await preferences.getByRole('checkbox', { name: 'peanut' }).check()
  await capture(page, info, 'preferences')
  await preferences.getByRole('button', { name: 'Save preferences' }).click()
  await expect(preferences).toBeHidden()
  await send(page, 'make it two')
  await expect(page.locator('.reply').last()).toContainText('?')
  await expect(page.getByRole('region', { name: 'Order preview' })).toHaveCount(0)
  await send(page, 'Order egg fried rice')
  await expect(page.locator('.reply').last()).toContainText(/egg|allerg|vegetarian|cannot|safe|diet|match/i)
  await expect(page.getByRole('region', { name: 'Order preview' })).toHaveCount(0)
  await capture(page, info, 'refusal')
  await send(page, 'Order one Mysore Masala Dosa')
  const preview = page.getByRole('region', { name: 'Order preview' })
  await expect(preview).toContainText(/1 × Mysore Masala Dosa/i)
  await expect(page.getByRole('list', { name: 'Tool calls' }).last()).toContainText('preview order')
  await send(page, 'make it two')
  await expect(preview).toContainText(/2 × Mysore Masala Dosa/i)
  const before = await page.request.get('/api/orders')
  expect(await before.json()).toEqual({ orders: [] })
  await capture(page, info, 'preview')
  await page.reload()
  await expect(preview).toContainText(/2 × Mysore Masala Dosa/i)
  await page.getByRole('button', { name: 'Confirm order', exact: true }).click()
  await expect(preview).toHaveCount(0)
  if (info.project.name === 'mobile') await page.getByRole('button', { name: /Cart/i }).first().click()
  const orders = info.project.name === 'mobile' ? page.getByRole('dialog', { name: 'Cart' }) : page.getByRole('complementary')
  await orders.getByText('Track order', { exact: true }).first().click()
  await expect(orders.locator('article').first()).toContainText(/2 × Mysore Masala Dosa/i)
  await capture(page, info, 'tracking')
  await page.getByRole('button', { name: 'Cancel order', exact: true }).first().click()
  await page.getByRole('button', { name: 'Yes, cancel order' }).click()
  await expect(orders.locator('article').first()).toContainText(/cancelled/i)
  await capture(page, info, 'cancelled')
  expect(failures).toEqual([])
})

test('signup, logout and sign back in preserve the saved profile', async ({ page }, info) => {
  const email = randomUUID() + '@example.test'
  const password = randomUUID()
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign up' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('combobox', { name: 'City' }).selectOption({ label: 'Pune' })
  await page.getByRole('button', { name: 'Sign up' }).click()
  await page.getByRole('button', { name: 'Preferences' }).click()
  await page.getByRole('button', { name: 'Log out' }).click()
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.getByRole('button', { name: 'Preferences' }).click()
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'City' })).toHaveValue('Pune')
  await capture(page, info, 'signed-in')
})

test('an expired preview needs a fresh review before checkout', async ({ page }, info) => {
  await page.clock.install()
  await page.goto('/')
  await page.getByRole('button', { name: 'Try demo' }).click()
  await send(page, 'Order one Mysore Masala Dosa')
  const preview = page.getByRole('region', { name: 'Order preview' })
  await expect(preview.getByRole('button', { name: 'Confirm order', exact: true })).toBeEnabled()
  await page.clock.fastForward('00:10:01')
  await expect(preview.getByRole('button', { name: 'Refresh preview' })).toBeVisible()
  await capture(page, info, 'expired-preview')
  await page.clock.setSystemTime(new Date())
  await preview.getByRole('button', { name: 'Refresh preview' }).click()
  await expect(preview.getByRole('button', { name: 'Confirm order', exact: true })).toBeEnabled()
  await preview.getByRole('button', { name: 'Decline' }).click()
  await expect(preview).toHaveCount(0)
  const orders = await page.request.get('/api/orders')
  expect(await orders.json()).toEqual({ orders: [] })
})

for (const delivery of ['push', 'fallback'] as const) {
  test(`order tracking reflects an external cancellation via ${delivery}`, async ({ page, request }, info) => {
    const streamPath = '/api/orders/stream'
    const account = page.request
    expect((await account.post('/api/auth/demo', { data: {} })).ok()).toBe(true)
    expect((await account.post('/api/cart', { data: { dishId: 'D0001' } })).ok()).toBe(true)
    const quote = await account.post('/api/checkout/preview', { data: {} })
    expect(quote.ok()).toBe(true)
    const { confirmationId } = await quote.json()
    const placement = await account.post('/api/checkout/place', { data: { confirmationId } })
    expect(placement.ok()).toBe(true)
    const { orderId } = await placement.json()

    if (delivery === 'push') {
      // A separate browser context must see an empty, immediately closed stream.
      expect((await request.get(streamPath)).status()).toBe(401)
      expect((await request.post('/api/auth/demo', { data: {} })).ok()).toBe(true)
      const other = await request.get(streamPath, { timeout: 10_000 })
      expect(other.headers()['content-type']).toContain('text/event-stream')
      const payload = (await other.text()).trim().replace(/^data:\s*/, '')
      expect(JSON.parse(payload)).toEqual({ orders: [] })
    }

    let reads = 0
    page.on('request', req => {
      if (new URL(req.url()).pathname === '/api/orders') reads++
    })
    if (delivery === 'fallback') await page.route('**' + streamPath, route => route.abort())
    const connected = delivery === 'push'
      ? page.waitForResponse(res => res.url().endsWith(streamPath) && res.status() === 200)
      : page.waitForEvent('requestfailed', req => req.url().endsWith(streamPath))
    await page.goto('/')
    await connected
    if (info.project.name === 'mobile') await page.getByRole('button', { name: /Cart,/ }).click()
    const status = page.locator('article:visible .status').first()
    await expect(status).toHaveText(/placed|accepted/i)
    const initialReads = reads
    expect((await account.post('/api/orders/' + orderId + '/cancel', { data: {} })).ok()).toBe(true)
    await expect(status).toHaveText(/cancelled/i)
    if (delivery === 'push') expect(reads).toBe(initialReads)
    else expect(reads).toBeGreaterThan(initialReads)
    await capture(page, info, 'tracking-' + delivery)
  })
}
