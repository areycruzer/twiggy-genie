import type { ChatInput, StreamEvent } from './types.js'

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

async function request(path: string, method: string, body?: unknown) {
  const response = await fetch('/api' + path, {
    method,
    cache: 'no-store',
    signal: AbortSignal.timeout(path === '/chat' ? 120_000 : 20_000),
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
  if (!response.ok) {
    const result = await response.json().catch(() => null)
    throw new RequestError(response.status, result?.error?.message ?? result?.message ??
      (response.status === 401 ? 'Please log in again.' : 'Unable to reach Twiggy. Please try again.'))
  }
  return response
}

export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const response = await request(path, method, body)
  return response.json()
}

export async function streamChat(input: ChatInput, emit: (event: StreamEvent) => void) {
  const response = await request('/chat', 'POST', input)
  if (!response.body) throw new RequestError(502, 'Genie returned an empty reply.')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let finished = false
  try {
    while (!finished) {
      const { value, done } = await reader.read()
      buffer += value ?? ''
      const lines = buffer.split('\n')
      buffer = done ? '' : lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        const event: StreamEvent = JSON.parse(line)
        if (event.type === 'error') throw new RequestError(400, event.message)
        emit(event)
        if (event.type === 'done') finished = true
      }
      if (done && !finished) {
        throw new RequestError(502, 'The reply was interrupted. Refresh your cart before trying again.')
      }
    }
  } finally {
    await reader.cancel()
  }
}
