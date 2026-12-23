import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Injectable } from 'injectkit';
import { Logger } from '@maroonedsoftware/logger';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { McpConfig, MCP_DEFAULT_MAX_SESSIONS, MCP_DEFAULT_SESSION_IDLE_TIMEOUT_MS } from './mcp.config.js';
import { McpServerFactory } from './mcp.server.factory.js';
import { createMcpRequestContext, mcpContext, type McpRequestContext } from './mcp.request.context.js';
import { refusedMcpHeader } from './mcp.request.origin.js';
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
 * is closed on the next request to the registry, without a timer of its own. At
 * {@link McpConfig.maxSessions} a new session replaces an idle one.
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
   * session id that is not an `initialize` still gets 400. So does a POST with no
   * parsed body. A `Host` or `Origin` that is not allowed gets 403, and an
   * `initialize` with no room for another session 503.
   *
   * `options.instructions` is resolved only when this request opens a session,
   * and the session keeps that text for its lifetime.
   */
  async handle(exchange: McpStatefulExchange, context: McpRequestContext, options: McpDispatchOptions = {}): Promise<void> {
    const { req, res, body, sessionId } = exchange;
    const subject = context.authenticationSession?.subject;

    const refused = refusedMcpHeader(this.config ?? {}, context, name => {
      const value = req.headers[name];
      return Array.isArray(value) ? value[0] : value;
    });
    if (refused !== undefined) {
      this.logger.warn('MCP request refused: header not allowed; see McpConfig.allowedHosts and allowedOrigins', { header: refused });
      writeJsonRpcError(res, 403, -32000, `${refused} not allowed`);
      return;
    }
    if (req.method === 'POST' && body === undefined) {
      // The SDK would read the request itself here, with no limit on its size.
      this.logger.warn('MCP POST arrived without a parsed body; check that the route runs the body parser');
      writeJsonRpcError(res, 400, -32700, 'Parse error: no request body');
      return;
    }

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
      if (this.isFull() && this.findDisplaceable(subject) === undefined) {
        this.logger.warn('MCP session refused: maxSessions reached and none can be closed', { sessions: this.sessions.size });
        writeJsonRpcError(res, 503, -32000, 'Too many sessions; try again later.');
        return;
      }
      session = await this.open(await resolveMcpInstructions(options.instructions, context), subject);
    }

    await this.run(session, exchange, context);
  }

  /** Runs one request on a session, which is not idle meanwhile. */
  private async run(session: McpSession, { req, res, body }: McpStatefulExchange, context: McpRequestContext): Promise<void> {
    // The session's `Server` holds what the client sent in `initialize`; hand it to
    // handlers. It is still undefined while the `initialize` request itself runs.
    const sessionContext = createMcpRequestContext({ ...context, clientCapabilities: session.server.getClientCapabilities() });
    session.active++;
    session.lastSeen = Date.now();
    try {
      await mcpContext.run(sessionContext, () => session.transport.handleRequest(req, res, body));
    } finally {
      session.active--;
      session.lastSeen = Date.now();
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
      await this.closeSession(id, session, 'MCP session closed for idleness');
    }
  }

  private async closeSession(id: string, session: McpSession, message: string): Promise<void> {
    this.logger.debug(message, { sessionId: id });
    await session.transport.close().catch((error: unknown) => this.logger.warn('MCP session failed to close', { sessionId: id, error }));
  }

  private isFull(): boolean {
    return this.sessions.size >= (this.config?.maxSessions ?? MCP_DEFAULT_MAX_SESSIONS);
  }

  /**
   * The session a new one for `subject` may displace, if there is any: the longest idle
   * of the subject holding the most. A subject holding fewer than the newcomer already
   * does is left alone, so a caller that keeps its sessions busy cannot use up everyone
   * else's.
   */
  private findDisplaceable(subject: string | undefined): { id: string; session: McpSession } | undefined {
    const held = new Map<string | undefined, number>();
    for (const session of this.sessions.values()) held.set(session.subject, (held.get(session.subject) ?? 0) + 1);
    const heldBy = (holder: string | undefined) => held.get(holder) ?? 0;

    let found: { id: string; session: McpSession } | undefined;
    for (const [id, session] of this.sessions) {
      if (session.active > 0 || heldBy(session.subject) < heldBy(subject)) continue;
      const lead = found === undefined ? 1 : heldBy(session.subject) - heldBy(found.session.subject);
      if (found === undefined || lead > 0 || (lead === 0 && session.lastSeen < found.session.lastSeen)) found = { id, session };
    }
    return found;
  }

  /**
   * Closes idle sessions until one for `subject` fits. Called once its `initialize` has
   * been accepted, not before: a caller sending malformed ones would otherwise close
   * other people's sessions without ever holding one itself.
   */
  private makeRoom(subject: string | undefined): void {
    while (this.isFull()) {
      const displaced = this.findDisplaceable(subject);
      // Concurrent requests took what was there when this one was let in. The next session makes up for it.
      if (displaced === undefined) return;
      this.sessions.delete(displaced.id);
      void this.closeSession(displaced.id, displaced.session, 'MCP session closed to make room');
    }
  }

  /** Opens a new session: a fresh `Server` connected to a new Streamable-HTTP transport. */
  private async open(instructions: string | undefined, subject: string | undefined): Promise<McpSession> {
    const server = this.factory.create(instructions);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: id => {
        this.makeRoom(subject);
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
