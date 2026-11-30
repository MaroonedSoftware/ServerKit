import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  ElicitRequestSchema,
  type CallToolResult,
  type ClientCapabilities,
  type ElicitRequest,
  type ElicitResult,
} from '@modelcontextprotocol/sdk/types.js';
import { McpDispatcher } from '../src/mcp.dispatcher.js';
import { McpServerFactory } from '../src/mcp.server.factory.js';
import { McpSessionRegistry } from '../src/mcp.session.registry.js';
import { McpToolHandlerMap, type McpToolHandler } from '../src/mcp.tool.handler.js';
import { McpResourceHandlerMap } from '../src/mcp.resource.handler.js';
import { McpPromptHandlerMap } from '../src/mcp.prompt.handler.js';
import { createMcpRequestContext, type McpToolContext } from '../src/mcp.request.context.js';
import type { McpConfig } from '../src/mcp.config.js';
import { mcpElicitationSupport, type McpElicitOptions } from '../src/mcp.elicitation.js';
import { makeAuthenticatedSession, makeContext, makeLogger } from './helpers.js';

/**
 * A tool that asks before it acts and reports what came back, so a test can see
 * the question reach the client and the answer reach the handler. With no
 * `elicit` on its context it says so, which is how a handler is meant to refuse.
 */
const confirmTool = (options?: McpElicitOptions): McpToolHandler & { seen: McpToolContext[] } => {
  const seen: McpToolContext[] = [];
  return {
    seen,
    definition: { name: 'confirm', inputSchema: { type: 'object', properties: {} } },
    async handle(_args, context): Promise<CallToolResult> {
      seen.push(context);
      if (!context.elicit) return { isError: true, content: [{ type: 'text', text: `cannot ask: ${mcpElicitationSupport(context)}` }] };
      try {
        const answer = await context.elicit({ message: 'Delete the persona Wayne?', requestedSchema: { type: 'object', properties: {} } }, options);
        events.push('tool answered');
        return { content: [{ type: 'text', text: `${answer.action} aborted=${String(context.signal?.aborted)}` }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: `failed: ${(error as Error).message}` }] };
      }
    },
  };
};

const buildDispatcher = (tool: McpToolHandler, overrides: Partial<McpConfig> = {}) => {
  const tools = new McpToolHandlerMap();
  tools.set('confirm', tool);
  const config: McpConfig = { serverName: 'elicit-server', version: '1.0.0', sessionMode: 'stateful', ...overrides };
  const logger = makeLogger();
  const factory = new McpServerFactory(tools, new McpResourceHandlerMap(), new McpPromptHandlerMap(), config, logger);
  return new McpDispatcher(factory, new McpSessionRegistry(factory, logger), config, logger);
};

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

const servers: HttpServer[] = [];
/** What happened in what order, for the test that pins when `dispatchStateful` settles. */
const events: string[] = [];
const clients: Client[] = [];

afterEach(async () => {
  events.length = 0;
  await Promise.all(clients.splice(0).map(client => client.close()));
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});

/** Serves the dispatcher statefully over real HTTP and returns its URL. */
const serve = async (dispatcher: McpDispatcher): Promise<URL> => {
  const server = createServer((req, res) => {
    void (async () => {
      const raw = req.method === 'POST' ? await readBody(req) : '';
      const sessionId = req.headers['mcp-session-id'];
      const context = createMcpRequestContext({ requestId: 'req-elicit', logger: makeLogger(), authenticationSession: makeAuthenticatedSession() });
      await dispatcher.dispatchStateful(
        { req, res, body: raw ? JSON.parse(raw) : undefined, sessionId: Array.isArray(sessionId) ? sessionId[0] : sessionId },
        context,
      );
      if (raw.includes('"tools/call"')) events.push('dispatch settled');
    })();
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
};

/** A connected client with the given capabilities; `answer` handles any elicitation it is sent. */
const connect = async (url: URL, capabilities: ClientCapabilities, answer?: (request: ElicitRequest) => Promise<ElicitResult>) => {
  const client = new Client({ name: 'elicit-client', version: '1.0.0' }, { capabilities });
  if (answer) client.setRequestHandler(ElicitRequestSchema, answer);
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(url));
  return client;
};

const callConfirm = async (client: Client): Promise<string> => {
  const result = (await client.callTool({ name: 'confirm', arguments: {} })) as CallToolResult;
  return result.content.map(part => (part.type === 'text' ? part.text : '')).join('');
};

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('mcpElicitationSupport', () => {
  it('is unknown when no capabilities are known (stateless)', () => {
    expect(mcpElicitationSupport(makeContext())).toBe('unknown');
  });

  it('is supported for an empty elicitation capability, which means form', () => {
    expect(mcpElicitationSupport(makeContext({ clientCapabilities: { elicitation: {} } }))).toBe('supported');
  });

  it('is supported when form is declared beside url', () => {
    expect(mcpElicitationSupport(makeContext({ clientCapabilities: { elicitation: { form: {}, url: {} } } }))).toBe('supported');
  });

  it('is unsupported for url mode alone', () => {
    expect(mcpElicitationSupport(makeContext({ clientCapabilities: { elicitation: { url: {} } } }))).toBe('unsupported');
  });

  it('is unsupported when the client sent capabilities without elicitation', () => {
    expect(mcpElicitationSupport(makeContext({ clientCapabilities: {} }))).toBe('unsupported');
  });
});

describe('context.elicit over a stateful session', () => {
  it('sends the question to the client and hands its answer to the handler', async () => {
    const asked: ElicitRequest[] = [];
    const url = await serve(buildDispatcher(confirmTool()));
    const client = await connect(url, { elicitation: {} }, async request => {
      asked.push(request);
      return { action: 'accept', content: {} };
    });

    expect(await callConfirm(client)).toBe('accept aborted=false');
    expect(asked).toHaveLength(1);
    expect(asked[0]?.params).toMatchObject({ mode: 'form', message: 'Delete the persona Wayne?' });
  });

  // A consumer that wraps the dispatch in a per-request database transaction depends on this: the
  // tool must run, question and all, before the dispatch it awaited returns and the transaction ends.
  it('does not settle dispatchStateful until the tool call has answered', async () => {
    const url = await serve(buildDispatcher(confirmTool()));
    const client = await connect(url, { elicitation: {} }, async () => {
      await delay(50);
      return { action: 'accept', content: {} };
    });
    await callConfirm(client);
    await delay(20);
    expect(events).toEqual(['tool answered', 'dispatch settled']);
  });

  it('hands a decline back as a decline', async () => {
    const url = await serve(buildDispatcher(confirmTool()));
    const client = await connect(url, { elicitation: { form: {} } }, async () => ({ action: 'decline' }));
    expect(await callConfirm(client)).toBe('decline aborted=false');
  });

  it('is absent for a client that did not declare elicitation', async () => {
    const tool = confirmTool();
    const url = await serve(buildDispatcher(tool));
    const client = await connect(url, {});
    expect(await callConfirm(client)).toBe('cannot ask: unsupported');
    expect(tool.seen[0]?.elicit).toBeUndefined();
  });

  it('is absent in stateless mode, where no question could be carried', async () => {
    const tool = confirmTool();
    const dispatcher = buildDispatcher(tool, { sessionMode: 'stateless' });
    const response = await dispatcher.dispatch(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'confirm', arguments: {} } },
      createMcpRequestContext({ requestId: 'req-1', logger: makeLogger() }),
    );
    expect(response).toMatchObject({ result: { content: [{ type: 'text', text: 'cannot ask: unknown' }] } });
    expect(tool.seen[0]?.elicit).toBeUndefined();
  });

  it('does not count the wait for the answer against requestTimeoutMs', async () => {
    const url = await serve(buildDispatcher(confirmTool(), { requestTimeoutMs: 50 }));
    const client = await connect(url, { elicitation: {} }, async () => {
      await delay(150);
      return { action: 'accept', content: {} };
    });
    expect(await callConfirm(client)).toBe('accept aborted=false');
  });

  it('rejects once the person has not answered within timeoutMs', async () => {
    const url = await serve(buildDispatcher(confirmTool({ timeoutMs: 30 })));
    const client = await connect(url, { elicitation: {} }, async () => {
      await delay(300);
      return { action: 'accept', content: {} };
    });
    expect(await callConfirm(client)).toMatch(/^failed: .*timed out/i);
  });
});
