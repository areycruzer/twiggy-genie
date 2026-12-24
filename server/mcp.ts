import { Router } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { AnySchema } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import { verifyIdentity, mintToken, revokeToken } from './auth.js';
import { definitions, execute, isToolName } from './commerce/index.js';
import type { ToolName } from './commerce/index.js';
import { errorDetails, HttpError, verifyOrigin } from './http.js';

const buildMcp = (userId: string) => {
  const server = new McpServer({ name: 'Twiggy Genie', version: '1.0.0' });
  for (const [name, definition] of Object.entries(definitions)) {
    if (!isToolName(name)) continue;
    server.registerTool<AnySchema, AnySchema>(name, definition, async (args: unknown): Promise<CallToolResult> => {
      try {
        const result = await execute(userId, name, args);
        return { structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        const { code, message, status } = errorDetails(error);
        const result = { error: { code, message, status } };
        return { isError: true, content: [{ type: 'text', text: JSON.stringify(result) }] };
      }
    });
  }
  return server;
};

export const mcp = Router();
mcp.use(verifyOrigin);
mcp.post('/', async (req, res, next) => {
  try {
    const { userId } = await verifyIdentity(req, 'mcp');
    const server = buildMcp(userId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => {
      void server.close().catch(() => console.error('MCP server close failed.'));
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    const { status, code, message } = errorDetails(error);
    if (res.headersSent) return next(error);
    if (status === 401) res.set('WWW-Authenticate', 'Bearer realm="Twiggy Genie"');
    res.status(status).json({ jsonrpc: '2.0', id: req.body?.id ?? null, error: { code: -32000, message, data: { code } } });
  }
});
mcp.all('/', async (req, res) => {
  await verifyIdentity(req, 'mcp');
  res.set('Allow', 'POST').status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Use POST for stateless Streamable HTTP.' } });
});

type McpOutput<Name extends ToolName> = z.infer<(typeof definitions)[Name]['outputSchema']>;
export type CallTool = <Name extends ToolName>(name: Name, args: unknown) => Promise<McpOutput<Name>>;
export type TraceTool = (name: ToolName, phase: 'start' | 'complete', ok?: boolean) => void;
type ToolContext = { readonly userId: string; readonly signal: AbortSignal; readonly trace: TraceTool };

export async function withMcp<T>(context: ToolContext, run: (call: CallTool) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'Genie Web', version: '1.0.0' });
  const options = { signal: context.signal, timeout: 8000 };
  let token: string | undefined;
  try {
    if (process.env.VERCEL === '1') {
      // A Vercel function has no loopback listener. Bind the same tools to the authenticated chat user.
      const [local, remote] = InMemoryTransport.createLinkedPair();
      await buildMcp(context.userId).connect(remote);
      await client.connect(local, options);
    } else {
      token = await mintToken(context.userId, 'internal');
      const url = `http://127.0.0.1:${process.env.PORT ?? '3000'}/mcp`;
      await client.connect(new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' },
      }), options);
    }
    const call: CallTool = async (name, args) => {
      context.trace(name, 'start');
      try {
        const validatedArgs = definitions[name].inputSchema.parse(args);
        const result = await client.callTool({ name, arguments: validatedArgs }, undefined, { signal: context.signal, timeout: 8000 });
        if (result.isError) {
          const parts = Array.isArray(result.content) ? result.content : [];
          const text = parts.find(part => part.type === 'text');
          const detail: unknown = text && 'text' in text ? JSON.parse(String(text.text)).error : undefined;
          if (detail && typeof detail === 'object' && 'code' in detail && 'message' in detail) {
            const status = 'status' in detail && typeof detail.status === 'number' ? detail.status : 409;
            throw new HttpError(String(detail.code), String(detail.message), status);
          }
          throw new HttpError('TOOL_FAILED', 'MCP could not complete that action.', 409);
        }
        const data = definitions[name].outputSchema.parse(result.structuredContent);
        context.trace(name, 'complete', true);
        return data as McpOutput<typeof name>;
      } catch (error) {
        context.trace(name, 'complete', false);
        throw error;
      }
    };
    return await run(call);
  } finally {
    try {
      await client.close();
    } finally {
      if (token) await revokeToken(token).catch(() => console.error('Could not revoke a short-lived internal token.'));
    }
  }
}
