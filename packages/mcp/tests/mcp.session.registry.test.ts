import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { McpServerFactory } from '../src/mcp.server.factory.js';
import { McpSessionRegistry } from '../src/mcp.session.registry.js';
import { McpToolHandlerMap } from '../src/mcp.tool.handler.js';
import { McpResourceHandlerMap } from '../src/mcp.resource.handler.js';
import { McpPromptHandlerMap } from '../src/mcp.prompt.handler.js';
import { createMcpRequestContext } from '../src/mcp.request.context.js';
import type { McpConfig } from '../src/mcp.config.js';
import { makeAuthenticatedSession, makeLogger } from './helpers.js';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A registry with one tool, `wait`, that takes `ms` to answer, so a request can be held in flight. */
const buildRegistry = (overrides: Partial<McpConfig> = {}) => {
  const tools = new McpToolHandlerMap();
  tools.set('wait', {
    definition: { name: 'wait', inputSchema: { type: 'object', properties: { ms: { type: 'number' } } } },
    async handle(args): Promise<CallToolResult> {
      await delay(Number(args.ms ?? 0));
      return { content: [{ type: 'text', text: 'done' }] };
    },
  });
  const config: McpConfig = { serverName: 'registry-server', version: '1.0.0', sessionMode: 'stateful', ...overrides };
  const logger = makeLogger();
  return new McpSessionRegistry(new McpServerFactory(tools, new McpResourceHandlerMap(), new McpPromptHandlerMap(), config, logger), logger, config);
};

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

const servers: HttpServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});

/** Serves the registry over real HTTP. The `x-subject` header names who the caller is authenticated as. */
const serve = async (registry: McpSessionRegistry): Promise<string> => {
  const server = createServer((req, res) => {
    void (async () => {
      const raw = req.method === 'POST' ? await readBody(req) : '';
      const header = (name: string) => {
        const value = req.headers[name];
        return Array.isArray(value) ? value[0] : value;
      };
      const authenticationSession = { ...makeAuthenticatedSession(), subject: header('x-subject') ?? 'user-1' };
      const context = createMcpRequestContext({ requestId: 'req-registry', logger: makeLogger(), authenticationSession });
      await registry.handle({ req, res, body: raw ? JSON.parse(raw) : undefined, sessionId: header('mcp-session-id') }, context);
    })();
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
};

const post = (url: string, message: unknown, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(message),
  });

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } },
};

/** Opens a session as `subject` and returns its id. */
const open = async (url: string, subject = 'user-1'): Promise<string> => {
  const response = await post(url, initialize, { 'x-subject': subject });
  await response.text();
  const id = response.headers.get('mcp-session-id');
  if (!id) throw new Error(`initialize answered ${response.status} with no session id`);
  return id;
};

const listTools = async (url: string, sessionId: string, subject = 'user-1') => {
  const response = await post(
    url,
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { 'mcp-session-id': sessionId, 'x-subject': subject, 'mcp-protocol-version': '2025-06-18' },
  );
  return { status: response.status, body: await response.text() };
};

describe('McpSessionRegistry', () => {
  it('answers 404 with -32001 for a session id it does not hold, so the client starts over', async () => {
    const url = await serve(buildRegistry());
    const { status, body } = await listTools(url, 'no-such-session');
    expect(status).toBe(404);
    expect(JSON.parse(body)).toMatchObject({ error: { code: -32001, message: 'Session not found' } });
  });

  it('still answers 400 when no session id is sent and the request is not an initialize', async () => {
    const url = await serve(buildRegistry());
    const response = await post(url, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32000 } });
  });

  it('serves a session to the subject that opened it', async () => {
    const url = await serve(buildRegistry());
    const id = await open(url, 'user-1');
    expect((await listTools(url, id, 'user-1')).status).toBe(200);
  });

  it('answers a session named under another subject as unknown, and leaves it working for its owner', async () => {
    const url = await serve(buildRegistry());
    const id = await open(url, 'user-1');

    const stranger = await listTools(url, id, 'user-2');
    expect(stranger.status).toBe(404);
    expect(JSON.parse(stranger.body)).toMatchObject({ error: { code: -32001 } });

    expect((await listTools(url, id, 'user-1')).status).toBe(200);
  });

  it('closes a session idle past sessionIdleTimeoutMs on the next request', async () => {
    const registry = buildRegistry({ sessionIdleTimeoutMs: 30 });
    const url = await serve(registry);
    const id = await open(url);
    expect(registry.size).toBe(1);

    await delay(60);
    expect((await listTools(url, id)).status).toBe(404);
    expect(registry.size).toBe(0);
  });

  it('never closes a session with a request in flight, however long it runs', async () => {
    const registry = buildRegistry({ sessionIdleTimeoutMs: 30 });
    const url = await serve(registry);
    const id = await open(url);

    const call = post(
      url,
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'wait', arguments: { ms: 120 } } },
      { 'mcp-session-id': id, 'mcp-protocol-version': '2025-06-18' },
    );
    await delay(70);
    // Another caller's request sweeps the registry while the call above is still running.
    await open(url, 'user-2');

    const response = await call;
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('done');
    expect((await listTools(url, id)).status).toBe(200);
  });
});
