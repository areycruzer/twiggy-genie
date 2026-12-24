import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { appUrl, chat, freshToken, type Turn } from './http.js'
import { intents, dishById, restaurantById, targetFor, type Intent } from './fixtures.js'
import { score } from './score.js'

const startedAt = new Date().toISOString()
const requireModel = process.argv.includes('--require-model')
const spacingArgs = process.argv.filter(arg => arg === '--model-spacing-ms' || arg.startsWith('--model-spacing-ms='))
const modelSpacingMs = Number(/^--model-spacing-ms=(\d+)$/.exec(spacingArgs[0] ?? '')?.[1] ?? 0)
if (spacingArgs.length && (spacingArgs.length !== 1 || modelSpacingMs < 1 || modelSpacingMs > 2_147_483_647)) {
  throw new RangeError('Specify --model-spacing-ms once with a positive integer up to 2147483647')
}
let nextTextStart = 0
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
  let pacingMs = 0
  let failure: string | null = null
  try {
    const token = await freshToken(intent.profile)
    async function textTurn(text: string) {
      const now = performance.now()
      while (performance.now() < nextTextStart) await delay(Math.ceil(nextTextStart - performance.now()))
      if (nextTextStart > now) pacingMs += performance.now() - now
      nextTextStart = performance.now() + modelSpacingMs
      return chat(token, { text })
    }
    const first = await textTurn(intent.text)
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
      turns.push(await textTurn('Add the first one'))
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
  const elapsedMs = Math.round(performance.now() - start - pacingMs)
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
  casesWithModelUsage: firstTurns.filter(turn => turn?.usage?.mode === 'model' && turn.usage.model?.trim() && turn.usage.provider?.trim()).length,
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
  ...(modelSpacingMs ? { modelSpacingMs, latencyExcludesPacing: true } : {}),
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
if (requireModel && summary.casesWithModelUsage !== total) {
  console.error('Missing first-turn model or provider evidence for', total - summary.casesWithModelUsage, 'of', total, 'cases')
  process.exitCode = 1
}
if (results.some(row => !row.success && (row.violations.length || row.reason !== row.fixtureMismatch))) {
  process.exitCode = 1
}
