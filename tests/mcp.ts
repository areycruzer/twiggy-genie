import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { appUrl } from './http.js'

export async function openMcp(token: string) {
  const client = new Client({ name: 'twiggy-contract-test', version: '1.0' })
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', appUrl), {
    requestInit: { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' },
  })
  await client.connect(transport, { timeout: 15_000 })
  const { tools } = await client.listTools()
  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args })
    assert.equal(Boolean(result.isError), false, name + ' rejected an expected success')
    const data = result.structuredContent
    assert(data && typeof data === 'object', name + ' must return structuredContent')
    assert(!JSON.stringify(data).includes(token), 'Credential appeared in tool output')
    return data
  }
  async function rejected(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args })
    assert.equal(result.isError, true, name + ' unexpectedly succeeded')
  }
  return { client, tools, call, rejected }
}
