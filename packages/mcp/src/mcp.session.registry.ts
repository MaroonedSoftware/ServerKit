import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Injectable } from 'injectkit';
import { Logger } from '@maroonedsoftware/logger';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { McpConfig, MCP_DEFAULT_SESSION_IDLE_TIMEOUT_MS } from './mcp.config.js';
import { McpServerFactory } from './mcp.server.factory.js';
import { createMcpRequestContext, mcpContext, type McpRequestContext } from './mcp.request.context.js';
import { resolveMcpInstructions, type McpDispatchOptions } from './mcp.instructions.js';

/**
 * A live MCP session: one SDK `Server` bound to one Streamable-HTTP transport,
 * the authentication subject that opened it, and what eviction needs to know.
 */
type McpSession = {
  server: Server;
  transport: StreamableHTTPServerTransport;
  /** `authenticationSession.subject` of the request that opened it; `undefined` for an unauthenticated one. */
  subject?: string;
  /** When a request for it last arrived or finished, in epoch milliseconds. */
  lastSeen: number;
  /** Requests for it still running; a session with one is never evicted. */
  active: number;
};

/** The HTTP exchange a stateful request needs — node's request/response plus the parsed body. */
export type McpStatefulExchange = {
  /** Inbound node request (koa's `ctx.req`). */
  req: IncomingMessage;
  /** Outbound node response (koa's `ctx.res`). The transport writes to it directly. */
  res: ServerResponse;
  /** Parsed JSON body — `ctx.parsedBody` on koa, `request.body` on fastify. */
  body: unknown;
  /** Value of the `Mcp-Session-Id` request header, if the client sent one. */
  sessionId?: string;
};

/**
 * Registry of long-lived MCP sessions for **stateful** mode. A `Server` +
 * `StreamableHTTPServerTransport` is created once per client (on the `initialize`
 * request), keyed by `Mcp-Session-Id`, and reused for every subsequent request in
 * that session. `initialize` runs once per client lifetime instead of once per
 * request, and the persistent connection can stream SSE and push server→client
 * messages — the capabilities stateless mode can't offer.
 *
 * A session belongs to the authentication subject that opened it. A request
 * naming the session under any other subject is answered exactly as an unknown
 * session is, 404, so a leaked `Mcp-Session-Id` neither works for nor reveals
 * itself to anybody else. A session idle past {@link McpConfig.sessionIdleTimeoutMs}
 * is closed on the next request to the registry, without a timer of its own.
 *
 * The tradeoff is session affinity: a session lives in one process's memory, so
 * requests must route back to the same node. This in-memory `Map` assumes that.
 * For multi-node deployments, front it with sticky routing, or externalize
 * session/event state (the SDK's `eventStore` option, backed by your optional
 * `@maroonedsoftware/cache` peer) so any node can resume a session.
 */
@Injectable()
export class McpSessionRegistry {
  private readonly sessions = new Map<string, McpSession>();

  constructor(
    private readonly factory: McpServerFactory,
    private readonly logger: Logger,
    private readonly config?: McpConfig,
  ) {}

  /**
   * Handle one stateful request. Reuses the session named by `Mcp-Session-Id`,
   * or opens a new one when the request is an `initialize`. The
   * {@link McpRequestContext} is made ambient (via {@link mcpContext}) for the
   * duration so tool/resource handlers see request-scoped state, exactly as in
   * stateless mode. The context is rebuilt with the session's negotiated
   * `clientCapabilities`, so only the
   * {@link import('./mcp.request.context.js').McpContextBase} fields of a custom
   * context survive.
   *
   * Writes the response (including SSE streams) directly to `exchange.res`.
   *
   * Answers 404 (JSON-RPC `-32001`, as the SDK transport does) for a session id
   * that is unknown, closed, idle-evicted or opened by another subject, which is
   * what tells a client to start over with `initialize`. A request with no
   * session id that is not an `initialize` still gets 400.
   *
   * `options.instructions` is resolved only when this request opens a session,
   * and the session keeps that text for its lifetime.
   */
  async handle(exchange: McpStatefulExchange, context: McpRequestContext, options: McpDispatchOptions = {}): Promise<void> {
    const { req, res, body, sessionId } = exchange;
    const subject = context.authenticationSession?.subject;
    await this.evictIdle();

    const found = sessionId ? this.sessions.get(sessionId) : undefined;
    let session = found !== undefined && found.subject === subject ? found : undefined;
    if (found !== undefined && session === undefined) {
      this.logger.warn('MCP session named by another subject; answering as unknown', { sessionId });
    }

    if (!session) {
      if (!isInitializeRequest(body)) {
        if (sessionId) {
          // A session that is gone (or not this caller's): the client starts over with initialize.
          writeJsonRpcError(res, 404, -32001, 'Session not found');
          return;
        }
        // No session and not an initialize handshake → the client must initialize first.
        writeJsonRpcError(res, 400, -32000, 'No valid session; send an initialize request first.');
        return;
      }
      session = await this.open(await resolveMcpInstructions(options.instructions, context), subject);
    }

    // The session's `Server` holds what the client sent in `initialize`; hand it to
    // handlers. It is still undefined while the `initialize` request itself runs.
    const sessionContext = createMcpRequestContext({ ...context, clientCapabilities: session.server.getClientCapabilities() });
    const live = session;
    live.active++;
    live.lastSeen = Date.now();
    try {
      await mcpContext.run(sessionContext, () => live.transport.handleRequest(req, res, body));
    } finally {
      live.active--;
      live.lastSeen = Date.now();
    }
  }

  /** How many sessions are open. For diagnostics and tests. */
  get size(): number {
    return this.sessions.size;
  }

  /**
   * Closes every session idle past {@link McpConfig.sessionIdleTimeoutMs} with no
   * request in flight. Run on every request, so a busy registry stays trimmed and
   * an idle one holds only what was open when it went quiet.
   */
  private async evictIdle(): Promise<void> {
    const cutoff = Date.now() - (this.config?.sessionIdleTimeoutMs ?? MCP_DEFAULT_SESSION_IDLE_TIMEOUT_MS);
    const idle = [...this.sessions.entries()].filter(([, session]) => session.active === 0 && session.lastSeen < cutoff);
    for (const [id, session] of idle) {
      this.sessions.delete(id);
      this.logger.debug('MCP session closed for idleness', { sessionId: id });
      await session.transport.close().catch((error: unknown) => this.logger.warn('MCP session failed to close', { sessionId: id, error }));
    }
  }

  /** Opens a new session: a fresh `Server` connected to a new Streamable-HTTP transport. */
  private async open(instructions: string | undefined, subject: string | undefined): Promise<McpSession> {
    const server = this.factory.create(instructions);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: id => {
        this.sessions.set(id, session);
        this.logger.debug('MCP session opened', { sessionId: id });
      },
    });

    transport.onclose = () => {
      if (transport.sessionId) {
        this.sessions.delete(transport.sessionId);
        this.logger.debug('MCP session closed', { sessionId: transport.sessionId });
      }
    };

    // Declared after the transport whose callback names it; the callback runs only once `initialize` lands.
    const session: McpSession = { server, transport, subject, lastSeen: Date.now(), active: 0 };
    await server.connect(transport);
    return session;
  }
}

/** Writes a bare JSON-RPC error, the shape the SDK transport answers its own refusals with. */
const writeJsonRpcError = (res: ServerResponse, status: number, code: number, message: string): void => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
};
