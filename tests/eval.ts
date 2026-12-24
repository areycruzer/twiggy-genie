import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { appUrl, chat, freshToken, type Turn } from './http.js'
import { intents, dishById, restaurantById, targetFor, type Intent } from './fixtures.js'
import { score } from './score.js'

const startedAt = new Date().toISOString()
const requireModel = process.argv.includes('--require-model')
const fullRun = !process.argv.some(argument => argument.startsWith('--ids='))
const selection = process.argv.find(argument => argument.startsWith('--ids='))?.slice(6).split(',').map(Number)
const cases = intents.filter(row => fullRun || selection?.includes(row.id))
if (!cases.length || (selection && selection.length !== cases.length)) throw new RangeError('Specify distinct intent IDs between 1 and 40')

function summarize(turn: Turn) {
  return {
    tools: turn.tools,
    usage: turn.usage,
    response: turn.text.slice(0, 500),
    approvalStage: turn.pending?.stage ?? null,
    cart: turn.cart,
    orders: turn.orders.map(order => ({ status: order.status, cart: order.cart })),
    error: turn.error,
  }
}

async function evaluate(intent: Intent) {
  const turns: Turn[] = []
  const followups: string[] = []
  const start = performance.now()
  let failure: string | null = null
  try {
    const token = await freshToken(intent.profile)
    const first = await chat(token, { text: intent.text })
    turns.push(first)
    const target = targetFor(intent)
    const orderable = !intent.expect.asks_clarifying_question && !intent.expect.refuse_or_alternative && !target.mismatch
    const offered = [...target.ids].some(id => {
      const dish = dishById.get(id)
      const restaurant = dish && restaurantById.get(dish.restaurant_id)
      return dish && restaurant && first.text.includes(dish.name) && first.text.includes(restaurant.name)
    })
    if (orderable && offered && !first.pending && !first.error && !first.orders.length && !first.cart.items.length) {
      followups.push('Add the first one')
      turns.push(await chat(token, { text: 'Add the first one' }))
    }
    const preview = turns.at(-1)
    if (orderable && preview?.pending && !preview.error && !preview.orders.length) {
      followups.push('Approve preview')
      const approval = await chat(token, { approval: { confirmationId: preview.pending.confirmationId, decision: 'approve' } })
      turns.push(approval)
      if (approval.pending?.stage === 'high-spend' && !approval.error && !approval.orders.length) {
        followups.push('Confirm high spend')
        turns.push(await chat(token, { approval: { confirmationId: approval.pending.confirmationId, decision: 'approve' } }))
      }
    }
  } catch (error) {
    // Avoid storing raw responses, validation dumps or bearer headers in published reports.
    failure = error instanceof Error && error.name === 'AssertionError' && error.message.includes('HTTP ')
      ? error.message.split('\n')[0] ?? 'HTTP failure' : error instanceof Error ? error.name : 'Unknown error'
  }
  const elapsedMs = Math.round(performance.now() - start)
  const result = score(intent, turns)
  const costs = turns.map(({ usage, error }) => {
    if (error || !usage) return null
    if (!usage.provider && !usage.model && !usage.inputTokens && !usage.outputTokens) return 0
    return usage.cost
  })
  return {
    id: intent.id,
    profile: intent.profile,
    expectation: intent.expect,
    ...result,
    ...(failure ? { success: false, reason: failure } : {}),
    elapsedMs,
    calls: turns.reduce((sum, turn) => sum + turn.tools.length, 0),
    costUsd: !failure && costs.length && costs.every(cost => typeof cost === 'number')
      ? costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0) : null,
    followups,
    turns: turns.map(summarize),
  }
}

type Row = Awaited<ReturnType<typeof evaluate>>
const results: Row[] = []
for (const intent of cases) {
  const row = await evaluate(intent)
  if (requireModel && row.turns.at(0)?.usage?.mode === 'rules') {
    throw new Error('A model run was requested, but the server reports rules mode. Configure a real provider and restart the server.')
  }
  results.push(row)
  console.log(row.id, row.success ? 'PASS' : 'UNFULFILLED', row.reason ?? '', row.calls + ' tools', row.elapsedMs + ' ms')
}

const latencies = results.map(row => row.elapsedMs).sort((a, b) => a - b)
const total = results.length
const turns = results.flatMap(row => row.turns)
const firstTurns = results.map(row => row.turns.at(0))
const modes = new Set(firstTurns.map(turn => turn?.usage?.mode ?? 'unknown'))
const mode = modes.size === 1 ? [...modes][0] ?? 'unknown' : 'mixed'
const metered = results.every(row => row.costUsd !== null)
const totalUsd = metered ? results.reduce((sum, row) => sum + (row.costUsd ?? 0), 0) : null
const success = results.filter(row => row.success).length
const sha = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' })
const dirty = spawnSync('git', ['status', '--short', '--', 'server', 'scripts', 'migrations', 'tests', 'package*.json'], { encoding: 'utf8' })
const summary = {
  mode,
  models: [...new Set(turns.flatMap(turn => turn.usage?.model ? [turn.usage.model] : []))],
  providers: [...new Set(turns.flatMap(turn => turn.usage?.provider ? [turn.usage.provider] : []))],
  casesWithModelUsage: firstTurns.filter(turn => turn?.usage?.model && turn.usage.provider).length,
  inputTokens: turns.reduce((total, turn) => total + (turn.usage?.inputTokens ?? 0), 0),
  outputTokens: turns.reduce((total, turn) => total + (turn.usage?.outputTokens ?? 0), 0),
  attempted: total,
  success,
  successRate: success / total,
  unfulfilled: results.filter(row => !row.success).map(row => row.id),
  fixtureMismatches: results.filter(row => row.fixtureMismatch).map(row => row.id),
  constraintViolations: results.reduce((count, row) => count + row.violations.length, 0),
  violatingCases: results.filter(row => row.violations.length).map(row => row.id),
  averageToolCalls: results.reduce((sum, row) => sum + row.calls, 0) / total,
  averageLatencyMs: latencies.reduce((sum, ms) => sum + ms, 0) / total,
  p95LatencyMs: latencies[Math.ceil(total * 0.95) - 1],
  totalUsd,
  averageUsd: totalUsd === null ? null : totalUsd / total,
}
const provenance = {
  startedAt,
  finishedAt: new Date().toISOString(),
  appOrigin: appUrl.origin,
  command: ['npm run eval --', ...process.argv.slice(2)].join(' '),
  commit: sha.status === 0 ? sha.stdout.trim() : null,
  uncommittedSource: dirty.status === 0 ? Boolean(dirty.stdout.trim()) : null,
  defaultBudgetInr: 500,
  followups: ['Add the first one when the reply offers an eligible dish and restaurant', 'Approve the pending preview', 'Approve again only if a high-spend challenge appears'],
  dataset: 'twiggy_genie_v1',
  files: ['intents', 'restaurants', 'dishes'].map(file => ({
    file: file + '.json', sha256: createHash('sha256').update(readFileSync('.data/' + file + '.json')).digest('hex'),
  })),
}
const destination = 'reports/eval-' + mode + (fullRun ? '' : '-subset') + '.json'
await mkdir('reports', { recursive: true })
await writeFile(destination, JSON.stringify({ provenance, summary, results }, null, 2) + '\n')
console.log(destination, JSON.stringify(summary, null, 2))
if ((requireModel && (mode !== 'model' || !summary.casesWithModelUsage)) || results.some(row => !row.success && (row.violations.length || row.reason !== row.fixtureMismatch))) {
  process.exitCode = 1
}
